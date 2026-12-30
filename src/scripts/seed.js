// Seed script for PixelMart.
//
//   npm run seed          -> refuses to run on a non-empty database
//   npm run seed:reset    -> drops marketplace data (including legacy dev
//                            collections + GridFS buckets) and seeds fresh
//
// Accounts are created through Better Auth itself so password hashing matches
// production sign-ups. Product thumbnails reuse the real artwork bundled with
// the Next.js client at <CLIENT_ORIGIN>/images/products/*.jpg.
import { BUCKETS, COLLECTIONS, closeDB, col, connectDB, ensureIndexes, getDb } from "../config/db.js"
import { env } from "../config/env.js"
import { getAuth } from "../config/auth.js"
import { calcFinalPrice, formatBytes, round2, slugify } from "../utils/helpers.js"
import { uploadBuffer } from "../services/gridfs.js"

const RESET = process.argv.includes("--reset")
const CLIENT_URL = (process.env.CLIENT_ORIGIN || "http://localhost:3000").replace(/\/$/, "")

const CATEGORIES = [
  {
    name: "UI Kits & Templates",
    slug: "ui-kits-templates",
    description: "Ready-to-customise interfaces, dashboards and website templates for modern product teams.",
    image: "/images/products/modern-ui-kit.jpg",
  },
  {
    name: "Icons & Graphics",
    slug: "icons-graphics",
    description: "Icon systems, illustration packs, patterns and backgrounds that make interfaces feel finished.",
    image: "/images/products/line-icon-mega-pack.jpg",
  },
  {
    name: "3D Assets",
    slug: "3d-assets",
    description: "Render-ready 3D characters, scenes, shapes and product mockups for standout visuals.",
    image: "/images/products/3d-character-bundle.jpg",
  },
  {
    name: "Photos & Stock",
    slug: "photos-stock",
    description: "High-resolution photography collections curated for campaigns, websites and editorial work.",
    image: "/images/products/nature-photo-pack.jpg",
  },
  {
    name: "Presentations & Docs",
    slug: "presentations-docs",
    description: "Pitch decks, business presentations and resume systems that help you tell a clear story.",
    image: "/images/products/pitch-deck-template.jpg",
  },
  {
    name: "Code, Audio & Themes",
    slug: "code-audio-themes",
    description: "Developer themes, sound libraries and design resources for building polished digital products.",
    image: "/images/products/vs-code-themes.jpg",
  },
]

// file, name, category slug, regularPrice, discountPrice, fileType, tags, shortDescription, description
const PRODUCTS = [
  ["dark-mode-ui-kit.jpg", "Dark Mode UI Kit", "ui-kits-templates", 49, 39, "FIG", ["ui kit", "dark mode", "figma", "components"], "A polished dark-mode design system with 120+ components, tokens and responsive screens.", "Ship beautiful dark interfaces faster with a complete Figma design system. Includes colour and typography tokens, auto-layout components, 24 ready-made screens, empty states, form elements and a detailed style guide. Organised with variables so you can re-theme the entire kit in minutes."],
  ["modern-ui-kit.jpg", "Modern Web UI Kit", "ui-kits-templates", 59, 44, "FIG", ["ui kit", "web design", "figma", "landing page"], "A clean, conversion-focused web UI kit with 90 responsive sections and a full component library.", "Everything you need to design a modern marketing site or SaaS product. The kit includes hero variations, feature grids, pricing tables, testimonials, navigation patterns, footers and a neatly structured component library with text and effect styles."],
  ["mobile-app-ui-kit.jpg", "Mobile App UI Kit", "ui-kits-templates", 45, null, "FIG", ["mobile", "app design", "ios", "android"], "60+ mobile screens for onboarding, profiles, feeds and checkout with light and dark variants.", "Design native-feeling mobile experiences with a comprehensive app UI kit. Covers onboarding flows, authentication, home feeds, search, messaging, settings, profiles and payments. Every screen uses auto layout and reusable components for fast iteration."],
  ["ecommerce-ui-kit.jpg", "E-commerce UI Kit", "ui-kits-templates", 55, 42, "FIG", ["ecommerce", "ui kit", "checkout", "figma"], "Complete online-store interface kit with product cards, carts, checkout and order management screens.", "Launch storefront designs without starting from zero. This kit includes 45 screens spanning product discovery, filters, product detail, cart, multi-step checkout, order tracking and account management, plus a reusable component library."],
  ["saas-dashboard-kit.jpg", "SaaS Dashboard Kit", "ui-kits-templates", 69, 49, "FIG", ["dashboard", "saas", "admin", "charts"], "An analytics dashboard kit with 30 data-heavy screens, chart widgets and table patterns.", "A complete analytics workspace design system for SaaS products. Includes metric cards, revenue and retention charts, data tables, billing screens, team management, activity feeds and role-based settings — all built from consistent components and tokens."],
  ["dashboard-charts-kit.jpg", "Dashboard Charts Kit", "ui-kits-templates", 35, 25, "FIG", ["charts", "data viz", "dashboard", "widgets"], "40 editable chart widgets covering trends, funnels, cohorts and financial reporting.", "A focused chart library for analytics dashboards. Each widget is fully editable, responsive and annotated with usage tips, covering line, bar, area, donut, funnel, heatmap and financial chart patterns in light and dark themes."],
  ["portfolio-website-template.jpg", "Portfolio Website Template", "ui-kits-templates", 39, null, "ZIP", ["portfolio", "website template", "html", "tailwind"], "A responsive personal portfolio template with case study pages and a working contact form.", "Showcase your work with a fast, accessible portfolio template. Built with semantic HTML and Tailwind CSS, it includes home, work index, case study, about and contact layouts, dark mode, subtle scroll animations and clear customisation instructions."],
  ["email-templates.jpg", "Responsive Email Templates", "ui-kits-templates", 29, 19, "ZIP", ["email", "newsletter", "marketing", "templates"], "24 mobile-friendly email templates for product launches, newsletters and transactional messages.", "Stop fighting email clients. This pack contains 24 tested HTML email templates including welcome sequences, newsletters, product launches, receipts and password resets, with inline styles and clear variables for quick personalisation."],

  ["animated-icon-pack.jpg", "Animated Icon Pack", "icons-graphics", 25, 19, "ZIP", ["icons", "animation", "lottie", "ui"], "150 animated Lottie icons for navigation, feedback, media and commerce states.", "Bring micro-interactions to life with 150 optimised Lottie animations. Every icon ships as JSON, GIF and SVG previews in line and filled styles, with consistent stroke weights and editable colours in After Effects."],
  ["line-icon-mega-pack.jpg", "Line Icon Mega Pack", "icons-graphics", 19, null, "ZIP", ["icons", "svg", "line icons", "design system"], "1,200 pixel-perfect line icons in SVG, Figma and icon-font formats.", "A dependable icon system for product design. Includes 1,200 carefully drawn line icons on a 24px grid in three weights, delivered as SVG, a Figma library and an icon font with a searchable catalog."],
  ["3d-icon-set.jpg", "3D Icon Set", "icons-graphics", 45, 35, "ZIP", ["3d icons", "render", "blender", "graphics"], "80 playful 3D icons rendered in 4K with transparent backgrounds and source files.", "Give landing pages and presentations depth with a consistent set of 80 3D icons. Each icon includes a high-resolution transparent PNG, WebP and editable Blender source with organised materials and lighting."],
  ["social-media-icons.jpg", "Social Media Icon Set", "icons-graphics", 12, null, "ZIP", ["social media", "icons", "branding", "svg"], "A crisp set of 90 social platform icons in brand, monochrome and glass styles.", "Everything you need for footers, share sheets and campaigns. Includes 30 platforms in three styles across SVG and PNG, with consistent optical sizing and updated glyphs for current brand marks."],
  ["weather-icon-set.jpg", "Weather Icon Set", "icons-graphics", 15, 9, "ZIP", ["weather", "icons", "line", "filled"], "120 weather icons covering forecasts, alerts and day-night states in line and filled styles.", "A complete weather icon family for apps and dashboards. Includes sunny, cloudy, rain, snow, storm, wind, humidity and alert states, delivered as editable SVG and ready-to-use PNG sprites."],
  ["vector-pattern-library.jpg", "Vector Pattern Library", "icons-graphics", 24, 18, "ZIP", ["patterns", "vector", "backgrounds", "branding"], "60 seamless vector patterns for brand backgrounds, packaging and social graphics.", "Add texture without the guesswork. This library contains 60 seamless patterns in AI, EPS and SVG formats, grouped into geometric, organic and retro collections with swatch files for quick recolouring."],
  ["hand-drawn-doodle-set.jpg", "Hand-drawn Doodle Set", "icons-graphics", 18, null, "ZIP", ["doodles", "illustration", "hand drawn", "svg"], "200 charming hand-drawn doodles, arrows, underlines and spots for expressive layouts.", "Add warmth to websites and slides with 200 hand-drawn elements. Delivered as individual SVGs and a Figma file with smooth, editable strokes — perfect for annotations, callouts and playful accents."],
  ["abstract-backgrounds.jpg", "Abstract Backgrounds Pack", "icons-graphics", 22, 16, "ZIP", ["backgrounds", "abstract", "gradients", "4k"], "40 high-resolution abstract backgrounds for hero sections, covers and social posts.", "A versatile collection of mesh gradients, fluid shapes and grain textures. Every background is supplied at 4K in JPG and WebP plus editable source vectors for consistent hero and cover artwork."],

  ["3d-abstract-shapes.jpg", "3D Abstract Shapes", "3d-assets", 49, 39, "ZIP", ["3d", "shapes", "blender", "abstract"], "60 render-ready abstract 3D shapes with studio lighting and transparent PNG exports.", "Build eye-catching heroes and decks with 60 glossy, matte and glass-like 3D shapes. Includes 4K PNG renders, optimised WebP files and organised Blender scenes with lighting and camera setups."],
  ["3d-character-bundle.jpg", "3D Character Bundle", "3d-assets", 89, 69, "ZIP", ["3d characters", "blender", "rigged", "illustration"], "12 stylised rigged 3D characters ready for product visuals, apps and animation.", "A friendly cast of 12 rigged characters in a consistent stylised look. Each character includes Blender source, FBX export, 4K renders and six pose presets so you can drop them into landing pages and explainer videos."],
  ["isometric-3d-room-kit.jpg", "Isometric 3D Room Kit", "3d-assets", 55, null, "ZIP", ["isometric", "3d", "interior", "blender"], "A modular isometric room kit with 140 furniture and decor pieces plus 8 finished scenes.", "Create detailed isometric interiors by mixing and matching 140 modular pieces. Includes 8 pre-built scenes, materials, lighting, Blender source and high-resolution renders for web and print."],
  ["isometric-city-pack.jpg", "Isometric City Pack", "3d-assets", 59, 45, "ZIP", ["isometric", "city", "3d", "blender"], "Build vibrant miniature city scenes with 120 modular buildings, vehicles and props.", "A playful isometric city construction kit. Combine 120 buildings, roads, trees, vehicles and street props with consistent scale and materials, delivered with Blender source and 4K transparent renders."],
  ["studio-product-mockups.jpg", "Studio Product Mockups", "3d-assets", 39, 29, "ZIP", ["mockups", "product", "psd", "branding"], "30 photorealistic studio mockups for packaging, devices and stationery with smart objects.", "Present branding and packaging in realistic studio lighting. This pack includes 30 layered PSD mockups for boxes, bottles, pouches, phones and stationery with editable smart objects and adjustable shadows."],

  ["nature-photo-pack.jpg", "Nature Photo Pack", "photos-stock", 35, 25, "ZIP", ["photos", "nature", "landscape", "stock"], "50 high-resolution nature photographs for websites, campaigns and editorial layouts.", "A calm, cohesive collection of mountain, forest, coastline and meadow photography. Shot in high resolution and delivered in JPG and WebP with generous commercial usage rights."],
  ["aerial-drone-stills.jpg", "Aerial Drone Stills", "photos-stock", 42, null, "ZIP", ["photos", "aerial", "drone", "landscape"], "35 4K aerial photographs of coastlines, cities and roads with a cinematic colour grade.", "Add a sweeping perspective to your projects with 35 crisp drone photographs. Each image is supplied in 4K JPG and WebP plus a softer alternative grade for flexible art direction."],
  ["urban-street-photography.jpg", "Urban Street Photography", "photos-stock", 32, 24, "ZIP", ["photos", "urban", "street", "city"], "45 candid city photographs capturing architecture, street life and neon after dark.", "A moody, human collection of street photography from five cities. Includes daytime architecture, evening street scenes and neon-lit night shots in high-resolution JPG and WebP."],

  ["business-presentation.jpg", "Business Presentation Template", "presentations-docs", 32, 24, "ZIP", ["presentation", "slides", "business", "keynote"], "A 90-slide business presentation system with charts, timelines and team layouts.", "Present clearly and confidently with 90 editable slides covering company overviews, roadmaps, financial summaries, team introductions and case studies. Includes PowerPoint, Keynote and Google Slides versions."],
  ["pitch-deck-template.jpg", "Startup Pitch Deck Template", "presentations-docs", 39, 29, "ZIP", ["pitch deck", "startup", "fundraising", "slides"], "A 45-slide investor pitch deck with market sizing, traction and financial model layouts.", "Tell your startup story the way investors expect. This template covers problem, solution, market, product, traction, go-to-market, team and financial slides with clear guidance notes and editable charts."],
  ["resume-cv-template-pack.jpg", "Resume & CV Template Pack", "presentations-docs", 15, 9, "ZIP", ["resume", "cv", "template", "career"], "20 ATS-friendly resume and cover letter templates in Word and Pages formats.", "Land more interviews with clean, ATS-friendly templates. Includes 20 resume designs, matching cover letters and a job application tracker in editable DOCX, Pages and PDF formats with a clear writing guide."],

  ["vs-code-themes.jpg", "VS Code Theme Collection", "code-audio-themes", 12, null, "ZIP", ["vs code", "themes", "developer", "editor"], "6 carefully balanced light and dark themes for VS Code with matching terminal palettes.", "Code in comfort all day. This collection includes six hand-tuned themes in light and dark variants, a matching terminal palette, italic support options and clear installation steps for VS Code and compatible editors."],
  ["sound-effects-library.jpg", "Sound Effects Library", "code-audio-themes", 34, 26, "ZIP", ["audio", "sound effects", "sfx", "video"], "180 royalty-free sound effects for UI feedback, video editing and motion design.", "Bring interactions and edits to life with 180 crisp sound effects — clicks, notifications, whooshes, transitions, ambient textures and foley. Delivered as WAV and MP3 with organised folders and usage notes."],
  ["gradient-mesh-bundle.jpg", "Gradient Mesh Theme Pack", "code-audio-themes", 20, 14, "ZIP", ["gradients", "themes", "mesh", "backgrounds"], "50 vivid gradient mesh themes with CSS snippets, code exports and 4K background renders.", "A designer-friendly gradient toolkit with 50 curated mesh themes. Each theme includes CSS code, an editable source file, and a 4K JPG render so you can carry the same look from design to production."],
]

// Main seed accounts come from .env; extra demo accounts use safe defaults so
// the marketplace has several creators and reviewers.
const ACCOUNTS = [
  {
    key: "admin",
    email: process.env.ADMIN_EMAIL || "admin@pixelmart.dev",
    password: process.env.ADMIN_PASSWORD || "AdminPass123",
    name: process.env.ADMIN_NAME || "Avery Admin",
    role: "admin",
    bio: "Keeps PixelMart safe, fair and full of great digital products.",
    profileImage: "/images/logo-mark.png",
  },
  {
    key: "buyer",
    email: process.env.BUYER_EMAIL || "buyer@pixelmart.dev",
    password: process.env.BUYER_PASSWORD || "BuyerPass123",
    name: process.env.BUYER_NAME || "Jordan Lee",
    role: "buyer",
    bio: "Product designer who loves well-crafted UI kits and 3D assets.",
    profileImage: "",
  },
  {
    key: "seller",
    email: process.env.SELLER_EMAIL || "seller@pixelmart.dev",
    password: process.env.SELLER_PASSWORD || "SellerPass123",
    name: process.env.SELLER_NAME || "Riley Chen",
    role: "seller",
    storeName: process.env.SELLER_STORE || "Northstar Studio",
    storeDescription:
      "Northstar Studio crafts thoughtful UI kits, design systems and 3D assets used by product teams in more than 40 countries. Every download is production-ready and updated regularly.",
    bio: "Design systems designer and founder of Northstar Studio.",
    profileImage: "",
  },
  {
    key: "seller2",
    email: process.env.SELLER2_EMAIL || "aria@pixelmart.dev",
    password: process.env.SELLER2_PASSWORD || "SellerPass123",
    name: "Aria Patel",
    role: "seller",
    storeName: "Aria Makes",
    storeDescription:
      "Playful illustrations, icon systems and presentation templates from Aria Makes. Made to help small teams look polished without a big design budget.",
    bio: "Illustrator and template designer.",
    profileImage: "",
  },
  {
    key: "seller3",
    email: process.env.SELLER3_EMAIL || "marcus@pixelmart.dev",
    password: process.env.SELLER3_PASSWORD || "SellerPass123",
    name: "Marcus Brooks",
    role: "seller",
    storeName: "Frame & Form",
    storeDescription:
      "Photography, 3D scenes and developer resources for makers who care about the details. Curated collections, ready for commercial work.",
    bio: "Photographer and 3D artist.",
    profileImage: "",
  },
  {
    key: "buyer2",
    email: process.env.BUYER2_EMAIL || "maya@pixelmart.dev",
    password: process.env.BUYER2_PASSWORD || "BuyerPass123",
    name: "Maya Thompson",
    role: "buyer",
    bio: "Freelance web designer and founder of a small studio.",
    profileImage: "",
  },
  {
    key: "buyer3",
    email: process.env.BUYER3_EMAIL || "noah@pixelmart.dev",
    password: process.env.BUYER3_PASSWORD || "BuyerPass123",
    name: "Noah Williams",
    role: "buyer",
    bio: "Indie developer launching a SaaS product.",
    profileImage: "",
  },
]

const SELLER_ASSIGNMENT = ["seller", "seller2", "seller3"]
const SEED_REVIEWS = [
  ["buyer", 0, 5, "Beautifully organised Figma file. I re-themed the whole kit for a client project in under an hour and the components held up perfectly."],
  ["buyer", 4, 5, "Exactly what our dashboard needed. The chart variants are consistent and the tokens made handoff to engineering effortless."],
  ["buyer2", 1, 5, "Clean sections, sensible naming and responsive layouts. I used it to design a landing page in a single afternoon."],
  ["buyer2", 2, 4, "Great mobile patterns. I would love a few more empty states, but the quality is excellent overall."],
  ["buyer3", 4, 5, "Bought this for our SaaS admin redesign. Saved us at least two weeks of design work."],
  ["buyer3", 7, 4, "The email templates render properly in Gmail and Outlook. Variables are easy to swap out."],
  ["buyer", 8, 5, "The Lottie animations are smooth and genuinely useful. Dropped them straight into our React app."],
  ["buyer2", 9, 5, "Enormous, consistent icon set. Searching the catalog file is quick and the grid is spot on."],
  ["buyer3", 10, 5, "These 3D icons elevated our landing page immediately. Blender files are tidy too."],
  ["buyer", 16, 5, "Stunning 3D shape renders. The transparent PNGs made compositing in Figma trivial."],
  ["buyer2", 17, 4, "Charming characters with solid rigs. Poses saved me time on our onboarding illustrations."],
  ["buyer3", 21, 5, "The photos are gorgeous and genuinely high resolution. Perfect for our nature campaign."],
  ["buyer", 24, 5, "The pitch deck gave us a clear structure. We adapted it for our seed round and it looked fantastic."],
  ["buyer2", 25, 5, "Updated my resume and portfolio with this pack and landed three interviews in a week."],
  ["buyer3", 28, 5, "Calm, well-pitched UI sounds. They make our app feel much more polished."],
]

function categoryIdFor(slugMap, slug) {
  return slugMap.get(slug)
}

async function resetDatabase() {
  const db = getDb()
  const collectionsToDrop = [
    COLLECTIONS.users, COLLECTIONS.sessions, COLLECTIONS.accounts,
    COLLECTIONS.verifications, COLLECTIONS.jwks, COLLECTIONS.categories,
    COLLECTIONS.products, COLLECTIONS.orders, COLLECTIONS.payments, COLLECTIONS.reviews,
    // Legacy development collections from earlier prototypes
    "user", "session", "account", "verification",
    "images.files", "images.chunks", "digitalFiles.files", "digitalFiles.chunks",
  ]
  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name))
  for (const name of collectionsToDrop) {
    if (existing.has(name)) await db.collection(name).drop()
  }
  // Drop any other GridFS buckets created during earlier experiments.
  for (const name of existing) {
    if (/\.(files|chunks)$/.test(name) && !collectionsToDrop.includes(name)) {
      await db.collection(name).drop()
    }
  }
}

async function ensureAccount(account) {
  const auth = getAuth()
  try {
    const result = await auth.api.signUpEmail({
      body: { email: account.email, password: account.password, name: account.name },
    })
    if (!result?.user?.id) throw new Error("auth.api.signUpEmail returned no user")
  } catch (error) {
    // If the account already exists (non-reset re-run), continue and reset its profile.
    const message = String(error?.message || error)
    if (!/already exists|user.*exist/i.test(message)) throw error
  }
  const user = await col(COLLECTIONS.users).findOne({ email: account.email })
  if (!user) throw new Error(`Could not create seed account ${account.email}`)
  const now = new Date()
  const update = {
    role: account.role,
    name: account.name,
    isBlocked: false,
    emailVerified: true,
    profileImage: account.profileImage || "",
    image: account.profileImage || "",
    bio: account.bio || "",
    phone: "",
    storeName: account.storeName || "",
    storeDescription: account.storeDescription || "",
    wishlist: [],
    updatedAt: now,
  }
  if (account.role === "seller") {
    update.sellerApplication = {
      storeName: account.storeName,
      storeDescription: account.storeDescription,
      status: "approved",
      submittedAt: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
      reviewedAt: new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000),
      reviewedBy: null,
      rejectionReason: "",
    }
  } else {
    update.sellerApplication = null
  }
  await col(COLLECTIONS.users).updateOne({ _id: user._id }, { $set: update })
  return { ...user, ...update }
}

function buildProductSeed(index) {
  const [file, name, categorySlug, regularPrice, discountPrice, fileType, tags, shortDescription, description] = PRODUCTS[index]
  const sellerKey = SELLER_ASSIGNMENT[index % SELLER_ASSIGNMENT.length]
  return {
    file, name, categorySlug, regularPrice, discountPrice, fileType, tags,
    shortDescription, description, sellerKey, slug: slugify(name),
  }
}

async function run() {
  await connectDB()
  const db = getDb()

  if (RESET) {
    await resetDatabase()
    await ensureIndexes(db)
    console.log("Reset: dropped marketplace and legacy collections + GridFS buckets.")
  } else {
    const existingUsers = await col(COLLECTIONS.users).countDocuments({})
    const existingProducts = await col(COLLECTIONS.products).countDocuments({})
    if (existingUsers > 0 || existingProducts > 0) {
      console.log("Database already contains data. Run `npm run seed:reset` to wipe and reseed.")
      return
    }
    await ensureIndexes(db)
  }

  // 1) Accounts
  const users = {}
  for (const account of ACCOUNTS) {
    users[account.key] = await ensureAccount(account)
  }
  console.log(`Accounts ready: ${ACCOUNTS.map((a) => `${a.role}:${a.email}`).join(", ")}`)

  // 2) Categories
  const now = new Date()
  const slugMap = new Map()
  for (const category of CATEGORIES) {
    const doc = {
      name: category.name,
      slug: category.slug,
      description: category.description,
      image: `${CLIENT_URL}${category.image}`,
      isActive: true,
      createdAt: now,
      updatedAt: now,
    }
    const result = await col(COLLECTIONS.categories).insertOne(doc)
    slugMap.set(category.slug, result.insertedId)
  }

  // 3) Products + private GridFS digital files
  const productDocs = []
  for (let index = 0; index < PRODUCTS.length; index += 1) {
    const seed = buildProductSeed(index)
    const seller = users[seed.sellerKey]
    const regularPrice = round2(seed.regularPrice)
    const discountPrice = seed.discountPrice == null ? null : round2(seed.discountPrice)
    const finalPrice = calcFinalPrice(regularPrice, discountPrice)
    const fileBuffer = Buffer.from(
      [
        `PixelMart digital product sample`,
        `================================`,
        ``,
        `Product: ${seed.name}`,
        `Creator: ${seller.storeName || seller.name}`,
        `Format: ${seed.fileType}`,
        `License: Single-user commercial license (demo seed file)`,
        ``,
        `This is the seeded sample file for "${seed.name}". It demonstrates the`,
        `secure download flow: files are stored privately in GridFS and can only`,
        `be fetched with a short-lived signed URL issued to verified buyers.`,
        ``,
        `Thank you for supporting independent creators on PixelMart!`,
      ].join("\n"),
      "utf8"
    )
    const originalName = `${seed.slug}-sample.txt`
    const fileId = await uploadBuffer(BUCKETS.digitalFiles, fileBuffer, {
      filename: originalName,
      contentType: "text/plain; charset=utf-8",
      metadata: { uploadedBy: seller._id, originalName, size: fileBuffer.length },
    })

    const createdAt = new Date(now.getTime() - (PRODUCTS.length - index) * 3 * 24 * 60 * 60 * 1000)
    const thumbnail = `${CLIENT_URL}/images/products/${seed.file}`
    const siblingFiles = PRODUCTS.filter((row) => row[2] === seed.categorySlug && row[0] !== seed.file)
      .slice(0, 2)
      .map((row) => `${CLIENT_URL}/images/products/${row[0]}`)

    // Leave a few examples in non-approved states for the admin dashboard:
    // 26 = Resume & CV pack (pending), 27 = VS Code themes (rejected),
    // 28 = Sound Effects Library (approved), 29 = Gradient Mesh pack (archived).
    let status = "approved"
    let rejectionReason = ""
    if (index === 29) status = "archived"
    else if (index === 27) {
      status = "rejected"
      rejectionReason = "Please attach a higher-resolution preview image and clarify which license applies to the theme files."
    } else if (index === 26) status = "pending"

    const doc = {
      name: seed.name,
      slug: seed.slug,
      shortDescription: seed.shortDescription,
      description: seed.description,
      categoryId: categoryIdFor(slugMap, seed.categorySlug),
      sellerId: seller._id,
      thumbnail,
      previewImages: [thumbnail, ...siblingFiles],
      digitalFileKey: String(fileId),
      fileName: originalName,
      regularPrice,
      discountPrice,
      finalPrice,
      tags: seed.tags,
      fileType: seed.fileType,
      fileSize: formatBytes(fileBuffer.length),
      status,
      rejectionReason,
      isFeatured: status === "approved" && [0, 2, 4, 8, 10, 17].includes(index),
      totalSales: 0,
      averageRating: 0,
      totalReviews: 0,
      createdAt,
      updatedAt: createdAt,
      ...(status === "approved" ? { approvedAt: createdAt, approvedBy: users.admin._id } : {}),
      ...(status === "rejected" ? { reviewedAt: createdAt, reviewedBy: users.admin._id } : {}),
    }
    const result = await col(COLLECTIONS.products).insertOne(doc)
    productDocs.push({ ...doc, _id: result.insertedId })
  }

  // 4) Orders + payments spread across the last 6 months
  const approved = productDocs.filter((product) => product.status === "approved")
  const buyers = ["buyer", "buyer2", "buyer3"]
  const ordersPlan = [
    { buyer: "buyer", daysAgo: 168, items: [9, 16] },
    { buyer: "buyer", daysAgo: 151, items: [0, 4] },
    { buyer: "buyer", daysAgo: 133, items: [8] },
    { buyer: "buyer", daysAgo: 112, items: [24, 7] },
    { buyer: "buyer", daysAgo: 95, items: [14, 18] },
    { buyer: "buyer", daysAgo: 74, items: [0, 10] },
    { buyer: "buyer", daysAgo: 52, items: [21, 25] },
    { buyer: "buyer", daysAgo: 31, items: [4] },
    { buyer: "buyer", daysAgo: 17, items: [2] },
    { buyer: "buyer", daysAgo: 4, items: [9] },
    { buyer: "buyer2", daysAgo: 160, items: [1, 8] },
    { buyer: "buyer2", daysAgo: 139, items: [5] },
    { buyer: "buyer2", daysAgo: 121, items: [17] },
    { buyer: "buyer2", daysAgo: 101, items: [24, 11] },
    { buyer: "buyer2", daysAgo: 82, items: [2, 25] },
    { buyer: "buyer2", daysAgo: 61, items: [9, 15] },
    { buyer: "buyer2", daysAgo: 43, items: [20] },
    { buyer: "buyer2", daysAgo: 22, items: [1, 6] },
    { buyer: "buyer2", daysAgo: 9, items: [4] },
    { buyer: "buyer3", daysAgo: 156, items: [4, 23] },
    { buyer: "buyer3", daysAgo: 128, items: [10] },
    { buyer: "buyer3", daysAgo: 104, items: [7, 16] },
    { buyer: "buyer3", daysAgo: 79, items: [0, 22] },
    { buyer: "buyer3", daysAgo: 57, items: [21, 28] }, // 28 is the approved Sound Effects Library
    { buyer: "buyer3", daysAgo: 36, items: [9, 20] },
    { buyer: "buyer3", daysAgo: 14, items: [4] },
    { buyer: "buyer3", daysAgo: 2, items: [1, 8, 17] },
  ]

  const salesIncrement = new Map()
  const purchased = new Set() // `${buyerKey}:${productIndex}`
  let orderCounter = 0
  const txBase = Date.now()

  for (const plan of ordersPlan) {
    orderCounter += 1
    const buyer = users[plan.buyer]
    const orderDate = new Date(now.getTime() - plan.daysAgo * 24 * 60 * 60 * 1000)
    const items = plan.items.map((productIndex, itemPosition) => {
      const product = productDocs[productIndex]
      const commission = round2(product.finalPrice * 0.1)
      const sellerEarnings = round2(product.finalPrice - commission)
      const downloadCount = orderCounter % 3 === 0 ? 2 : plan.daysAgo < 20 ? 1 : 0
      const lastAccessedAt = downloadCount > 0
        ? new Date(Math.min(now.getTime() - 3600 * 1000, orderDate.getTime() + (itemPosition + 1) * 2 * 24 * 3600 * 1000))
        : null
      salesIncrement.set(productIndex, (salesIncrement.get(productIndex) ?? 0) + 1)
      purchased.add(`${plan.buyer}:${productIndex}`)
      return {
        productId: product._id,
        sellerId: product.sellerId,
        productName: product.name,
        productSlug: product.slug,
        productThumbnail: product.thumbnail,
        categoryName: CATEGORIES.find((category) => category.slug === product.categorySlug)?.name ?? "",
        regularPrice: product.regularPrice,
        discountPrice: product.discountPrice,
        finalPrice: product.finalPrice,
        quantity: 1,
        commission,
        sellerEarnings,
        fileType: product.fileType,
        fileSize: product.fileSize,
        fileName: product.fileName,
        digitalFileKey: product.digitalFileKey,
        downloadCount,
        lastAccessedAt,
      }
    })
    const totalAmount = round2(items.reduce((sum, item) => sum + item.regularPrice, 0))
    const finalAmount = round2(items.reduce((sum, item) => sum + item.finalPrice, 0))
    const discountAmount = round2(totalAmount - finalAmount)
    const orderNumber = `PM-SEED-${String(orderCounter).padStart(4, "0")}`
    const sessionId = `seed_session_${txBase}_${orderCounter}`
    const orderDoc = {
      orderNumber,
      buyerId: buyer._id,
      items,
      totalAmount,
      discountAmount,
      finalAmount,
      currency: env.stripeCurrency,
      paymentStatus: "paid",
      orderStatus: "completed",
      paymentMethod: "card",
      stripeSessionId: sessionId,
      transactionId: sessionId,
      paidAt: orderDate,
      createdAt: orderDate,
      updatedAt: orderDate,
    }
    const inserted = await col(COLLECTIONS.orders).insertOne(orderDoc)
    await col(COLLECTIONS.payments).insertOne({
      orderId: inserted.insertedId,
      buyerId: buyer._id,
      transactionId: `seed_${txBase}_${String(orderCounter).padStart(4, "0")}`,
      gateway: "stripe",
      amount: finalAmount,
      currency: env.stripeCurrency,
      status: "paid",
      validatedAt: orderDate,
      gatewayResponse: { seed: true, sessionId, payment_status: "paid", amount_total: Math.round(finalAmount * 100) },
      createdAt: orderDate,
    })
  }

  for (const [index, count] of salesIncrement.entries()) {
    await col(COLLECTIONS.products).updateOne({ _id: productDocs[index]._id }, { $inc: { totalSales: count } })
  }

  // 5) Genuine verified-purchase reviews
  const seededReviews = []
  for (const [buyerKey, productIndex, rating, comment] of SEED_REVIEWS) {
    if (!purchased.has(`${buyerKey}:${productIndex}`)) {
      console.warn(`Skipping review from ${buyerKey} on product ${productIndex}: no completed order.`)
      continue
    }
    const order = await col(COLLECTIONS.orders).findOne({
      buyerId: users[buyerKey]._id,
      paymentStatus: "paid",
      orderStatus: "completed",
      "items.productId": productDocs[productIndex]._id,
    })
    const reviewDoc = {
      productId: productDocs[productIndex]._id,
      buyerId: users[buyerKey]._id,
      orderId: order._id,
      rating,
      comment,
      createdAt: new Date(now.getTime() - (PRODUCTS.length - productIndex) * 24 * 60 * 60 * 1000),
      updatedAt: new Date(now.getTime() - (PRODUCTS.length - productIndex) * 24 * 60 * 60 * 1000),
    }
    await col(COLLECTIONS.reviews).insertOne(reviewDoc)
    seededReviews.push({ ...reviewDoc, buyerName: users[buyerKey].name })
  }

  const ratingRows = await col(COLLECTIONS.reviews)
    .aggregate([{ $group: { _id: "$productId", totalReviews: { $sum: 1 }, averageRating: { $avg: "$rating" } } }])
    .toArray()
  for (const row of ratingRows) {
    await col(COLLECTIONS.products).updateOne(
      { _id: row._id },
      { $set: { totalReviews: row.totalReviews, averageRating: Math.round(row.averageRating * 10) / 10 } }
    )
  }

  // 6) Demo notifications
  for (const key of ["buyer", "seller", "buyer2", "buyer3"]) {
    await col(COLLECTIONS.users).updateOne(
      { _id: users[key]._id },
      {
        $push: {
          notifications: {
            $each: [{
              _id: `seed-${key}-welcome`.padEnd(24, "0").slice(0, 24),
              type: "info",
              title: "Welcome to PixelMart",
              message: "Your account is ready. Explore the marketplace to discover digital products from independent creators.",
              link: "/products",
              read: false,
              createdAt: now,
            }],
            $position: 0,
          },
        },
      }
    )
  }

  const [categories, products, orders, payments, reviews] = await Promise.all([
    col(COLLECTIONS.categories).countDocuments({}),
    col(COLLECTIONS.products).countDocuments({}),
    col(COLLECTIONS.orders).countDocuments({}),
    col(COLLECTIONS.payments).countDocuments({}),
    col(COLLECTIONS.reviews).countDocuments({}),
  ])
  console.log("Seed complete:", { users: ACCOUNTS.length, categories, products, orders, payments, reviews })
  console.log("Approved products:", approved.length, "| Pending/rejected/archived examples are in the admin dashboard.")
  console.log("Sign in with the seed emails listed above using the passwords from your server .env (see .env.example defaults).")
}

run()
  .catch((error) => {
    console.error("Seed failed:", error)
    process.exitCode = 1
  })
  .finally(async () => {
    await closeDB().catch(() => {})
  })
