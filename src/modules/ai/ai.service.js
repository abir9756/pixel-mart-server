// Gemini-powered product assistant. The API key lives ONLY in server env and
// the model may only recommend real, approved products from MongoDB. When
// Gemini is unavailable the endpoint degrades to a deterministic local search.
import { COLLECTIONS, col } from "../../config/db.js"
import { env, isGeminiConfigured } from "../../config/env.js"
import { listCategories, PUBLIC_LOOKUP_STAGES, PROJECT_STAGE } from "../products/product.service.js"
import { productCard } from "../../utils/serializers.js"

const GEMINI_TIMEOUT_MS = 12000
const MAX_CANDIDATES = 60
const MAX_RECOMMENDATIONS = 6

const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "for", "to", "of", "in", "on", "with", "is", "are", "i", "im",
  "me", "my", "need", "want", "looking", "find", "show", "some", "good", "best", "please", "can",
  "you", "recommend", "suggest", "buy", "get", "under", "below", "over", "above", "between",
  "less", "more", "than", "max", "minimum", "maximum", "price", "budget", "about", "product",
  "products", "template", "templates", "digital", "cheap", "affordable", "around", "dollar",
  "dollars", "usd", "what", "which", "do", "have", "has", "that", "this", "it", "from",
])

function extractHints(query) {
  const text = String(query ?? "").toLowerCase()
  const hints = { minPrice: null, maxPrice: null }
  const between = text.match(/(?:between|from)\s*\$?\s*(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*\$?\s*(\d+(?:\.\d+)?)/)
  if (between) {
    hints.minPrice = Number(between[1])
    hints.maxPrice = Number(between[2])
  } else {
    const max = text.match(/(?:under|below|less than|max(?:imum)?|up to|within|budget(?: of)?)\s*\$?\s*(\d+(?:\.\d+)?)/)
    if (max) hints.maxPrice = Number(max[1])
    const min = text.match(/(?:over|above|more than|at least|starting at|min(?:imum)?)\s*\$?\s*(\d+(?:\.\d+)?)/)
    if (min) hints.minPrice = Number(min[1])
  }
  return hints
}

function meaningfulTokens(query) {
  return String(query ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 2 && !STOPWORDS.has(token) && !/^\d+$/.test(token))
    .slice(0, 10)
}

async function loadCandidates() {
  const docs = await col(COLLECTIONS.products)
    .aggregate([
      { $match: { status: "approved" } },
      { $sort: { totalSales: -1, averageRating: -1, _id: 1 } },
      { $limit: 120 },
      ...PUBLIC_LOOKUP_STAGES,
      PROJECT_STAGE,
    ])
    .toArray()
  return docs.map(productCard)
}

function applyHints(products, hints, categoryName) {
  return products.filter((product) => {
    if (hints.minPrice != null && product.finalPrice < hints.minPrice) return false
    if (hints.maxPrice != null && product.finalPrice > hints.maxPrice) return false
    if (categoryName && product.category?.name?.toLowerCase() !== categoryName.toLowerCase()) return false
    return true
  })
}

function scoreProduct(product, tokens, hints) {
  if (hints.minPrice != null && product.finalPrice < hints.minPrice) return 0
  if (hints.maxPrice != null && product.finalPrice > hints.maxPrice) return 0
  const haystack = [
    product.name,
    product.shortDescription,
    product.category?.name ?? "",
    (product.tags ?? []).join(" "),
    product.fileType,
    product.seller?.name ?? "",
  ]
    .join(" ")
    .toLowerCase()
  let score = 0
  for (const token of tokens) {
    if (product.name?.toLowerCase().includes(token)) score += 6
    if ((product.tags ?? []).some((tag) => String(tag).toLowerCase().includes(token))) score += 4
    if (product.category?.name?.toLowerCase().includes(token)) score += 3
    if ((product.shortDescription ?? "").toLowerCase().includes(token)) score += 2
  }
  // Small popularity tie-breaker so empty/greeting prompts still return useful picks.
  score += Math.min(3, product.totalSales / 25) + product.averageRating * 0.4
  if (!tokens.length && haystack) score += 1
  return score
}

function localRecommend(query, candidates, hints) {
  const tokens = meaningfulTokens(query)
  const ranked = candidates
    .map((product) => ({ product, score: scoreProduct(product, tokens, hints) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.product.totalSales - a.product.totalSales)
  const seen = new Set()
  const picks = []
  for (const entry of ranked) {
    if (seen.has(entry.product.id)) continue
    seen.add(entry.product.id)
    picks.push(entry.product)
    if (picks.length >= MAX_RECOMMENDATIONS) break
  }
  return picks
}

function buildFallbackAnswer(query, picks, hints) {
  if (!picks.length) {
    return "I could not find a matching approved product right now. Try a broader search, or browse the Explore page for all available digital products."
  }
  const names = picks.slice(0, 3).map((product) => product.name).join(", ")
  const priceNote =
    hints.maxPrice != null
      ? ` under $${hints.maxPrice}`
      : hints.minPrice != null
        ? ` above $${hints.minPrice}`
        : ""
  return `Here are ${picks.length} real PixelMart products${priceNote} that match "${String(query).slice(0, 120)}": ${names}${picks.length > 3 ? ", and more" : ""}. The AI service is currently unavailable, so these are ranked by a local catalog search.`
}

function buildCatalogContext(candidates, categories) {
  const lines = candidates.map((product) => {
    const tags = (product.tags ?? []).slice(0, 5).join(", ")
    return `- id=${product.id} | ${product.name} | category=${product.category?.name ?? "Uncategorized"} | price=$${product.finalPrice.toFixed(2)} | type=${product.fileType} | rating=${product.averageRating} (${product.totalReviews}) | sales=${product.totalSales} | tags=${tags}`
  })
  return [
    `Available approved categories: ${categories.map((category) => category.name).join(", ") || "none"}.`,
    "Approved product catalog (the ONLY products you may recommend):",
    ...lines,
  ].join("\n")
}

function parseGeminiJson(text) {
  const cleaned = String(text ?? "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```$/i, "")
    .trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    const start = cleaned.indexOf("{")
    const end = cleaned.lastIndexOf("}")
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1))
      } catch {
        return null
      }
    }
    return null
  }
}

async function callGemini({ query, candidates, categories, hints, catalogContext }) {
  const systemPrompt = [
    "You are PixelMart's friendly shopping assistant for a digital product marketplace.",
    "Follow these rules strictly:",
    "1. Recommend ONLY products whose id appears in the provided catalog. Never invent products, prices, ids, or sellers.",
    "2. Return at most 6 recommendedProductIds, ordered best match first.",
    "3. If nothing fits, return an empty list and say so honestly.",
    "4. Keep the message concise (1-3 sentences), helpful and grounded in the catalog.",
    "5. If the user asks a general question, answer briefly and optionally suggest relevant catalog products.",
    '6. Respond with raw JSON only, exactly: {"message": string, "recommendedProductIds": string[], "suggestedCategories": string[]}',
  ].join("\n")

  const userPrompt = [
    `Shopper request: ${query}`,
    hints.minPrice != null || hints.maxPrice != null
      ? `Price hints detected by the server: ${JSON.stringify(hints)}`
      : "No explicit price constraint detected.",
    catalogContext,
  ].join("\n\n")

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    env.geminiModel
  )}:generateContent`

  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": env.geminiApiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: [{ role: "user", parts: [{ text: userPrompt }] }],
      generationConfig: {
        temperature: 0.35,
        topP: 0.9,
        maxOutputTokens: 1024,
        responseMimeType: "application/json",
      },
    }),
    signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
  })

 if (!response.ok) {
  const errorBody = await response.text()

  console.error("[ai] Gemini API error:", {
    status: response.status,
    details: errorBody.slice(0, 1500),
  })

  const error = new Error(
    `Gemini request failed with status ${response.status}: ${errorBody.slice(0, 500)}`
  )

  error.status = response.status
  throw error
}
  const data = await response.json()
  const text = (data?.candidates?.[0]?.content?.parts ?? [])
    .map((part) => part?.text ?? "")
    .join("")
  const parsed = parseGeminiJson(text)
  if (!parsed || typeof parsed !== "object") throw new Error("Gemini returned a non-JSON response")
  return parsed
}

export async function recommendProducts(query) {
  const text = String(query ?? "").trim()
  const [candidates, categories] = await Promise.all([loadCandidates(), listCategories({ withCounts: true })])
  const hints = extractHints(text)

  const categoryMatches = categories.filter((category) => {
    const name = category.name.toLowerCase()
    return text.toLowerCase().includes(name)
  })
  const preferredCategory = categoryMatches[0]?.name ?? null

  // Prefer matching candidates when we have enough; otherwise widen the pool.
  let pool = applyHints(candidates, hints, preferredCategory)
  if (pool.length < 4) pool = applyHints(candidates, hints, null)
  if (pool.length === 0) pool = candidates

  const localPicks = localRecommend(text, pool, hints)

  if (!isGeminiConfigured() || candidates.length === 0) {
    return {
      query: text,
      answer: candidates.length
        ? buildFallbackAnswer(text, localPicks, hints)
        : "PixelMart does not have any approved products available right now. Please check back soon.",
      products: localPicks,
      suggestedCategories: [...new Set(localPicks.map((p) => p.category?.name).filter(Boolean))].slice(0, 3),
      aiPowered: false,
      fallbackReason: candidates.length === 0 ? "no_products" : "ai_not_configured",
      model: null,
    }
  }

  try {
    const catalogContext = buildCatalogContext(pool.slice(0, MAX_CANDIDATES), categories)
    const result = await callGemini({ query: text, candidates: pool, categories, hints, catalogContext })

    const byId = new Map(pool.map((product) => [product.id, product]))
    const requestedIds = Array.isArray(result.recommendedProductIds) ? result.recommendedProductIds : []
    const picked = []
    const seen = new Set()
    for (const rawId of requestedIds) {
      const id = String(rawId ?? "").trim()
      if (!id || seen.has(id)) continue
      const product = byId.get(id)
      if (!product) continue // never return a product that is not a real approved candidate
      seen.add(id)
      picked.push(product)
      if (picked.length >= MAX_RECOMMENDATIONS) break
    }

    const categoryNames = new Set(categories.map((category) => category.name))
    const aiCategories = (Array.isArray(result.suggestedCategories) ? result.suggestedCategories : [])
      .map((name) => String(name ?? "").trim())
      .filter((name) => categoryNames.has(name))
      .slice(0, 4)
    const suggestedCategories = aiCategories.length
      ? aiCategories
      : [...new Set((picked.length ? picked : localPicks).map((p) => p.category?.name).filter(Boolean))].slice(0, 3)

    const message = String(result.message ?? "").trim().slice(0, 900)
    return {
      query: text,
      answer: message || buildFallbackAnswer(text, picked.length ? picked : localPicks, hints),
      products: picked.length ? picked : localPicks,
      suggestedCategories,
      aiPowered: true,
      fallbackReason: null,
      model: env.geminiModel,
    }
  } catch (error) {
    console.error("[ai] Gemini unavailable, using local fallback:", error?.name || "Error", error?.message || "")
    return {
      query: text,
      answer: buildFallbackAnswer(text, localPicks, hints),
      products: localPicks,
      suggestedCategories: [...new Set(localPicks.map((p) => p.category?.name).filter(Boolean))].slice(0, 3),
      aiPowered: false,
      fallbackReason: error?.name === "TimeoutError" ? "ai_timeout" : "ai_unavailable",
      model: null,
    }
  }
}
