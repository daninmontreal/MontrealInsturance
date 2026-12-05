# IntakeQC — A Privacy-First Web Assistant for Québec Insurance Brokers

### A Startup Project Paper

*Working title. The product is a live, working web application (first release December 2026), currently in field testing with a practising Montréal insurance broker.*

---

## Abstract

Québec insurance brokers and agents spend a large share of their working day on a task that adds no value to their clients: collecting client information from documents and re-typing it into insurers' quoting systems. IntakeQC is a browser-based assistant that automates the collection and verification half of that work — driver's licence capture by photo OCR, vehicle identification by VIN decoding, property characteristics from official assessment rolls, address lookup by postal code, and a data-driven vehicle insurance cost estimate — and exports clean, structured files ready for entry into any insurer's portal. Its defining design decision is radical data locality: the application is a static web page with no server and no accounts, all client data stays in the user's own browser, and the reference databases (covering all 1,105 Québec municipalities, 2.59 million assessed properties and 5.31 million postal addresses) are stored on the device and queried offline. In a province governed by Law 25, one of North America's strictest privacy regimes, "your clients' data never leaves your computer" is not a feature — it is the product.

## 1. The Problem

An auto or home insurance quote begins long before pricing. The broker must assemble the client's driver's licence details, vehicle identification, property characteristics (year built, floor area, number of units, assessed values), and a dozen other facts, then key them — by hand, field by field — into each insurer's proprietary system. The information arrives scattered: a photo of a licence, a VIN on a registration certificate, a property the client describes from memory. Property facts in particular are tedious to verify, because Québec's municipal assessment rolls are public but practically inaccessible: there is no province-wide address lookup, and each municipality publishes its own enormous data file.

The consequences are measurable in kind if not yet in our own statistics: broker time consumed by transcription, errors introduced by manual copying (a mistyped digit in a licence number changes a birth date), and no quick way to sanity-check a vehicle's insurance cost before running full quotes.

## 2. The Product

IntakeQC organises intake into four work areas — Drivers, Vehicles, Properties, and Auto Evaluation:

- **Driver capture.** A photo of the front of a Québec licence is read by on-device OCR (French/English). The licence number itself encodes the holder's name code and date of birth; the tool decodes it and cross-checks it against the printed text, catching OCR and transcription errors automatically.
- **Vehicle capture.** A VIN is decoded against the NHTSA vPIC database, with a structural fallback parser for vehicles vPIC does not cover (some European-built imports).
- **Property lookup.** The client’s address is matched against a locally stored index of the official Québec assessment rolls — all 1,105 municipalities. A hit returns year built, floor and lot area, storeys, unit counts (including the whole building's), the cadastral matricule, and land/building/total assessed values. A postal-code field works in reverse: enter a code and pick the address from the official address registry (5.31 million addresses). Ambiguous matches are offered as candidates; the tool never silently "corrects" an address.
- **Auto evaluation.** Each vehicle is matched to the Insurance Bureau of Canada's *How Cars Measure Up* dataset (5,836 model variants) — the public face of the CLEAR rating system insurers themselves use — and combined with Groupement des assureurs automobiles (GAA) statistics by driver age band and region to produce a transparent ballpark premium estimate with its workings shown.
- **Export.** Everything exports to a structured spreadsheet (four sheets) or CSV, in French, English, or Chinese, ready for transcription into insurer systems.

![IntakeQC intake workflow](workflow.png)

## 3. Technology and Data

The application is deliberately unglamorous technology, chosen for trust and cost:

- **Static web app.** Plain HTML/CSS/JavaScript, hostable on any static host (e.g., GitHub Pages) at effectively zero marginal cost. No backend, no database server, no user accounts.
- **Offline-first data packs.** Government open data (MAMH assessment rolls; the Québec address registry, RQA) is pre-built on a computer into compact, per-municipality data packs and imported into the browser's IndexedDB. Imports are streamed pack-by-pack so that even a phone can load the full provincial dataset (~440 MB unpacked). An in-browser build path for the roll index is feasible — the source serves CORS headers — and is on the roadmap; the postal dataset's source does not, so it remains a pre-built pack.
- **Published reference data.** Vehicle risk indices come from the IBC; market averages from the GAA; theft rankings from Équité Association. The evaluation data ships as a single versioned JSON file alongside the app, refreshed annually.
- **Privacy by architecture.** Because there is no server, there is nothing to breach, subpoena, or misconfigure. Client records exist only in the user's browser storage; the licence number is excluded even from the app's own local snapshots. This is a structural answer to Law 25 obligations that cloud competitors must instead answer with policies and contracts.

![IntakeQC system architecture](architecture.png)

## 4. Market

Québec's private auto and property insurance market covers roughly five million insured vehicles (GAA) and an average auto premium of $1,067 (2025, property-damage portion). Distribution runs heavily through brokers and agents who multi-quote across insurers — exactly the workflow IntakeQC accelerates. The beachhead segment is independent brokerages and small agencies in Québec: numerous enough to matter, underserved by enterprise software, and directly exposed to Law 25 compliance costs that a no-server tool eliminates. The founding user's practice — a Montréal broker whose day is dominated by manual intake — is the design template. Expansion paths include other provinces (assessment and address data exist Canada-wide, though formats differ) and adjacent intake-heavy professions (mortgage brokerage, real-estate services).

## 5. Business Model

- **Subscription per seat** (indicatively CAD $15–25 per user per month), including the annual data-pack refreshes (assessment rolls, vehicle tables) that keep the tool correct — data maintenance is the natural recurring-value engine.
- **Free tier** with the current feature set for individual agents, to seed adoption and word of mouth within brokerages; paid tiers add multi-case management, brokerage-level sharing of (locally stored) templates, and priority data updates.
- **No transaction fees and no data monetisation** — the privacy promise is the brand; selling data would destroy it.

Unit economics are unusually forgiving: hosting is static, support is the main variable cost, and the data pipeline is automated except for a small number of annually refreshed statistical tables.

## 6. Competition and Differentiation

Insurers' own portals only begin *after* intake; generic CRMs store what is typed but do not verify it against official sources; enterprise broker-management systems are priced and deployed for large firms. IntakeQC's moat is the combination of (1) Québec-specific official data, pre-digested into an offline index no competitor offers as a local asset; (2) verification logic (licence-number decoding, roll matching, VIN fallback) accumulated from real casework; and (3) the no-server privacy architecture, which converts a compliance burden into a selling point.

## 7. Roadmap

1. **Now:** working product in field testing; public deployment on static hosting; trilingual interface (French/English/Chinese).
2. **Next:** in-browser roll-index building; quote logging per case, so estimates can be calibrated against real insurer quotes (the factors the tool already records — mileage, use, deductibles, violations — are waiting for this dataset).
3. **Later:** calibrated per-insurer estimate models; additional provinces; team features that preserve the local-first guarantee.

## 8. Risks

- **Source-data changes.** Government file formats evolve; mitigated by automated builders and regression anchors that verify known records after every rebuild.
- **Browser storage limits.** Mobile browsers may evict large local datasets for inactive sites; mitigated by home-screen installation guidance and painless re-import.
- **Scope discipline.** The tool prepares and verifies data; it does not quote or bind coverage, keeping it clear of insurer-system and licensing conflicts.
- **Estimate expectations.** Ballpark figures are labelled as such, with sources and ranges shown; calibration against logged quotes is planned before any stronger claim is made.

## 9. Conclusion

IntakeQC starts from a small, real pain — a broker re-typing client facts all day — and answers it with an unfashionable but powerful idea: put the province's public data on the professional's own device, verify everything locally, and send nothing anywhere. The result is a product that is cheap to run, easy to trust, and specifically fitted to Québec's data and privacy landscape. That fit is the business.

---

*Sources: Groupement des assureurs automobiles (GAA), Plan statistique automobile 2025; Insurance Bureau of Canada, How Cars Measure Up 2026; Équité Association, 2025 Québec vehicle-theft rankings; Ministère des Affaires municipales et de l'Habitation (MAMH), rôles d'évaluation foncière; Référentiel québécois des adresses (RQA).*
