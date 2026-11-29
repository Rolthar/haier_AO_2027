# Panel B: privacy, marketing and consumer compliance review

Lens: the Privacy Act 1988 and the APPs (as amended by the Privacy and Other Legislation Amendment Act 2024), the Spam Act 2003, ACMA sender ID rules, and how brands handle photos of children. This is not legal advice. It sets out what Haier's legal team and Tennis Australia (TA) will ask about, and what tends to end up in the news. Written 29 Nov 2026.

**Verdict:** the engineering is sound and in places privacy-aware: hashed tokens, a private bucket, Sydney regions, and no personal information (PII) passed to Neon Badger. But the five reports were written in isolation. Together they collect more data than the activations need, they handle children four different ways, they quietly assume Haier may reuse the photos for marketing, and they put a marketing opt-in on the download page. That last choice could turn the "factual" SMS into a commercial message.

---

## 1. Checking the legal claims in the reports

| Claim | Report | Finding |
|---|---|---|
| Unregistered alphanumeric sender IDs show as "Unverified" from 1 July 2026; registration open since 30 Nov 2025; done through a participating provider, with the entity confirming on ACMA Assist | 01 | **Correct.** ACMA confirms the 1 July 2026 "Unverified" over-stamp and that the register is live with no cut-off date. Registration goes through the provider; the entity confirms by email, and that confirmation also authorises the entity associate. **Addition:** check first whether Haier Australia has *already* registered "Haier" for its own service messages. If it has, ClickSend only needs adding as an associate. The ABR details must be current. |
| A factual photo-link SMS can be a *designated* commercial electronic message, needing no consent or unsubscribe | 01, 04 | **Half right, and dangerous as written.** Schedule 1 cl. 2 requires the message to consist of "no more than factual information". When the Act decides whether a message is commercial, s6(1)(c) counts "the content that can be located using the links" in it. **A download page that carries a marketing opt-in, offers or "shop Haier" makes the SMS commercial.** Designated messages must also still comply with **s17** (accurate sender identification). Report 01's plan to put the marketing opt-in *on the download page* therefore undoes its own Spam Act position. |
| ACMA enforcement against "transactional" messages: Ticketek; Latitude A$3.96M in 2026 | 01 | **Latitude is verified** (ACMA, April 2026: A$3.96M, 2.7M breaches, missing sender details and unsubscribe; a repeat offender). It is about missing sender information and unsubscribe, not specifically about "transactional" labelling. **The Ticketek claim is not verified.** Remove it or source it. |
| Children's Online Privacy Code: exposure draft March 2026, to be registered by 10 Dec 2026, commencement uncertain | 05 | **Correct** (draft released 31 Mar 2026; statutory registration deadline 10 Dec 2026; commencement and transition not confirmed). It is very unlikely to be *in force* for AO27. Its direction (best interests of the child, high-privacy defaults, limits on direct marketing to children) is still what TA, journalists and the OAIC will judge us against. The download page and the tennis wrapper are websites a child may use, so treat them as within its spirit. |
| "Host in Sydney so there is no overseas disclosure" | 05 | **Wrong.** The database and storage sit in Sydney, but: Resend has no Sydney sending region (confirm); Sentry is US/EU; Vercel build, runtime logs and observability are not limited to `syd1`; and an SMS to an NZ, UK or US number necessarily goes through overseas carriers. The APP 5 notice and privacy policy must say that some overseas disclosure can happen (APP 5.2(i)–(j), APP 8). |
| Under-15s cannot give valid consent | 05 | It is a reasonable working rule. The OAIC's APP guidelines presume capacity from 15 where an individual assessment isn't practical. It is not a statutory age. |

Points from the 2024 Amendment Act that the reports leave out: the **statutory tort for serious invasions of privacy** (in force since 2025, so misuse of a child's image is now directly actionable by the family); the **infringement notice regime**, which covers privacy policy content and direct marketing opt-out failures (low-cost enforcement for the OAIC); and APP 11.3, which now names **technical and organisational measures**. The automated-decision disclosures that start on 10 Dec 2026 don't apply; nothing here makes decisions.

## 2. Consent and age: four stations, four policies

| | Photo (04, 01) | Precision (02) | Rally (03) | Tennis (05) |
|---|---|---|---|---|
| Age question | "Anyone in the photo under 18?" | "Under 16 / parent consent" flag "if required" | None ("children share the curve") | "Are you 18 or over?" |
| Under-age handling | Guardian's mobile, guardian consent box | Unspecified | None | Play, collect nothing |
| Contact data | Mobile, optional name, optional email | Optional email + postcode | Not specified | Name, email, postcode, interest (and the cloud schema adds a phone) |
| Public display | n/a | First name + last initial | First name + last initial | n/a |
| Marketing | Unticked box on the iPad (04), or on the download page (01) | Consent checkbox | n/a | Unticked box |
| Image reuse | 12 MP original "used for marketing (subject to consent)" | n/a | n/a | n/a |

**One policy for all four (proposed):**

1. **One question, asked the same way at every station: "Are you 18 or over?"** Record only the answer, never a date of birth.
2. **Nobody under 18 provides contact details, and nobody under 18 is offered marketing.** No exceptions, including 15 to 17 year olds. (Client option: let 15 to 17 year olds receive their own photo by SMS with no marketing. Default: no.)
3. **Photo:** if anyone in the frame is under 18, a parent, guardian or the adult responsible for them today must be present. That adult enters *their* mobile and ticks one box: "I'm the parent/guardian or responsible adult for the children in this photo and I'm happy to receive it." If no such adult is there, no photo.
4. **Leaderboards:** at any age, a display name the guest chooses: a first name or nickname, at most 12 characters, never a surname or full name. Run the profanity filter, and the ambassador confirms the name aloud. No photos and no age shown.
5. **Tennis:** anyone may play without giving details (under-18s always; adults by tapping "Skip"). The form appears only to adults.
6. **No photo is ever reused for Haier marketing or social media** (see §3).
7. Every consent records: activation, text version and hash, timestamp, device and age answer.

## 3. Data minimisation, retention and the export

**What each activation collects:**

- **Photo:** mobile (the guest's, or the guardian's), *or* an email for international guests who choose it (one channel, not both); the age answer; consent version; the framed web-size JPEG. **Drop the optional first name** (an ambassador can search by the last 3 digits). **Drop uploading the 12 MP original.** It is "used for marketing" in report 04, a purpose no guest has agreed to, and it quintuples the size of any breach. If Haier wants user-generated content, that needs a *separate* image-use release, offered only for photos with no minors, written by Haier's lawyers. I recommend not offering it at all in 2027.
- **Precision and Rally:** display name and the age answer only. **No email or postcode** (report 02 offers them). If Haier wants leads, send guests to the bench. **Don't sync names to the cloud** (01 §5, 02 §6). Sync counts and scores with no names, or nothing. **Remove the nightly "Download CSV/DB"** of player rows to laptops (02 §6), and limit the backups (48 hourly copies) to the event.
- **Tennis:** first name, email, postcode (optional), appliance interest (optional) and an unticked marketing box. **Remove `phone_e164` from `tennis_entries`** (01 §5 contradicts 05). Under APP 3, an email is "reasonably necessary" only if the guest opts in or there is a prize draw. With neither, don't keep the entry; record a count. APP 2 (anonymity where practicable) supports the "Skip" button.
- **Photo iPad Queue tab (04 §7):** it shows the whole day's thumbnails of other guests, including children, on a handheld device in a crowd. Limit it to the last 60 minutes and put a PIN on the thumbnail view.

**Retention (proposed defaults; the client confirms):**

| Data | Delete |
|---|---|
| Rejected takes | Immediately (already in 04) |
| Photo and PII on the Photo Pi | 24 h after the cloud confirms receipt (not 72 h). Wipe `/data` at teardown |
| Download link and cloud photo | Link expires **28 Feb 2027**; the photo is deleted the same night |
| Mobile numbers and emails (photo) | With the photo on 28 Feb; nulled earlier once delivered plus 14 days, if support allows |
| Leaderboards (Pi, mini PC, their backups) | Wiped at teardown; a top-10 screenshot with no names may be kept |
| Tennis entries without opt-in | Not stored, or deleted 30 days after any prize draw |
| Opted-in leads | Deleted from Supabase 30 days after Haier confirms import |
| Supabase backups, Vercel logs, Sentry | Roll off on their own cycle (state 7 to 30 days in the deletion certificate) |
| Everything | **Certificate of deletion** from Rootech to Haier by 31 Mar 2027 |

**The export.** Only **opted-in adult leads**, with consent text, version, timestamp and source, because the Spam Act puts the burden of proving consent on Haier. **People who didn't opt in are never exported**; Haier gets aggregate counts only. **No photos and no photo-flow phone numbers** in the export unless the guest opted in to SMS marketing by name. It goes to one named Haier person, not Taboo by default. Preferred route: a direct import into Haier's CRM, or a single-use, time-limited download behind MFA. Fallback: an AES-256 ZIP with the password sent by a separate channel. Never by email attachment or a shared drive link. Each export is logged. **Admin roles:** `client_viewer` sees dashboards and counts, *not* PII rows or photos (01 gives it leads, photos and export). Only `rootech_ops` sees masked PII for support.

## 4. Residency, sub-processors, notices, rights and breaches

- **Residency:** Supabase `ap-southeast-2` and Vercel `syd1` are right. Also: scrub PII from Vercel logs and Sentry (`beforeSend`, no request bodies, no phone numbers in log lines); put Upstash in Sydney or use Vercel WAF limits; confirm where ClickSend stores message history and how long it keeps it, and whether it can be purged. Disclose overseas routing for international numbers and the Resend region.
- **Contracts:** Haier is the APP entity. Taboo and Rootech are its service providers under written terms: purpose limited to the activation, APP 11 security, a sub-processor list (Vercel, Supabase, ClickSend/Sinch, Resend, Sentry, Upstash, Tailscale), notice of a suspected breach within 24 h, deletion and a certificate, and no reuse. Neon Badger receives no PII (already in 05), and the contract should say so.
- **Notices:** Haier owns a **layered APP 5 notice** for each station: two lines on the iPad screen, the full text in a modal, and a QR code to Haier's privacy policy. It covers who collects, why, what happens if you decline (you can still play), disclosure to service providers, possible overseas disclosure, and the access, correction and complaints route. Ambassadors read a one-line script at the photo chair and the games. **Haier's privacy policy** must name event activations, photo delivery, retention and overseas providers, and be live by bump-in.
- **Access and deletion:** a Haier privacy inbox listed in the notice; a Rootech runbook to look up by phone or email, delete, and revoke the link within 5 business days (APP 12 allows 30 days). **Self-serve:** a "Delete my photo now" button on the download page.
- **NDB readiness:** the likeliest "eligible data breach" is **a mistyped number that sends a child's photo to a stranger**. The read-back screen, a "Not your photo? Tap here" button (revokes the link and alerts ops) and the SMS carrying no name all limit this. Also plan for a stolen Photo Pi or SD card, or a lost iPad (purge quickly, lock the enclosures, revoke tokens), and a leaked admin login (MFA is already in 01). Name the breach contacts for both companies for the event fortnight; make Haier's 30-day assessment and notification process the backstop.
- **Tennis Australia:** get TA's partner activation and data-capture guidelines *in writing*. Ask whether TA must approve on-site data capture; rules on photographing minors and whether ambassadors need Working with Children Checks; and approval to use AO marks in the photo frame, the SMS ("AO27"), the domain and the download page. AO ticket conditions let TA record patrons; they give **Haier** nothing.

## 5. The SMS and the download page

**SMS (GSM-7, under 160 characters):**
> Haier: Your Haier Performance Lab photo is ready. Download it by 28 Feb: https://<domain>/p/Ab3dE9xQ Not you? Tap the link to report it.

- **Must contain:** the registered sender ID plus "Haier" in the body (s17), factual content, the link and the expiry date.
- **Must not contain:** the guest's or a child's name, offers, hashtags or calls to action, emoji, public URL shorteners, "reply STOP" (an alphanumeric sender can't receive replies), or "AO" without TA approval.
- Hold sends that fall between 9 pm and 8 am in the recipient's time zone after a 5G backlog.

**Download page:**

- **Must contain:** Haier's name and contact details, the photo, Download and Share buttons, the expiry date, "Delete my photo now", "Not your photo?", and links to the privacy policy and collection notice.
- **Must not contain:** any marketing opt-in, offer, product promotion, competition or "shop" link (this keeps the SMS designated under s6(1)(c)); third-party analytics or ad pixels (Meta, Google, TikTok); social login; indexing. A prefilled share caption, if any, stays neutral.
- Keep the marketing opt-in on the iPad, collected once, at the point of collection.

## 6. Decisions and wording the client must supply

| By | Owner | Item |
|---|---|---|
| 3 Dec | Haier | APP entity name and ABN; who completes ACMA Assist; check for an existing "Haier" registration |
| 5 Dec | Taboo → TA | Lodge requests: data-capture approval, rules on photographing minors and WWCCs, use of AO marks in the frame, SMS and domain |
| 5 Dec | Haier | Download domain (register it now; new domains get filtered) |
| 10 Dec | Haier legal | Sign off the single age and consent policy (§2): 18 or 15 for own photo delivery; no photo reuse (confirm) |
| 10 Dec | Haier | Is there a prize? (Terms; a game of skill usually needs no permit.) Marketing channels: email only, or SMS too |
| 12 Dec | Haier | Retention dates (§3); export recipient and CRM; named admin users |
| 17 Dec | Haier legal | Final wording: three APP 5 short notices plus full text, the guardian consent line, the marketing opt-in, the SMS, the download page copy; privacy policy update live by 5 Jan |
| 19 Dec | Haier / Taboo / Rootech | Data processing terms, sub-processor list, breach contacts, 24 h notice clause |
| 8 Jan | Haier privacy officer | Walk-through of the bench build; ambassador consent and children briefing |
| ~5 Feb | Haier | Receive the export; confirm import |
| 28 Feb / 31 Mar 2027 | Rootech | Photo deletion / full deletion and certificate |

## 7. Top 10 changes, ranked

1. Adopt one age and consent policy across all four stations: "18 or over?"; no contact details or marketing from under-18s; guardian present for photos with minors; first-name or nickname leaderboards.
2. Never reuse photos for marketing: upload only the framed web copy, drop the 12 MP original, and keep photos out of client admin views.
3. Keep the download page free of promotions and opt-ins (Spam Act s6(1)(c) counts linked content), keep the SMS factual and Haier-identified, and add "Delete my photo" and "Not your photo?".
4. Export only opted-in adult leads with consent evidence, to one named Haier recipient over a secure channel; `client_viewer` sees aggregates only.
5. Set short, fixed retention: Pi 24 h; link and photo until 28 Feb 2027; leaderboards and backups wiped at teardown; certificate of deletion by 31 Mar 2027.
6. The games collect a display name only: no email or postcode, no cloud name sync, no nightly CSV/DB downloads.
7. Tennis: add "Skip and play" for adults, remove the phone field, and keep email only with an opt-in or prize.
8. Haier-owned layered APP 5 notices and an updated privacy policy that discloses overseas providers and routing (correct the "no overseas disclosure" claim).
9. Start the "Haier" sender ID registration this week under Haier's ABN (check for an existing registration), with a disclosed fallback number.
10. Breach readiness and TA sign-off: a runbook for wrong numbers and lost devices, 24 h breach notice in the contracts, PII scrubbed from logs and Sentry, and TA's written rules on data capture, minors and AO marks.

Sources: [ACMA: "Unverified" from 1 July](https://www.acma.gov.au/articles/2026-05/unregistered-branded-sms-be-labelled-unverified-1-july-acma-warns), [ACMA: register live](https://www.acma.gov.au/articles/2026-06/sms-sender-id-register-goes-live-help-protect-australians-scams), [Sinch on the register](https://sinch.com/engage/resources/sms-compliance/acma-sms-sender-id-register/), [Spam Act 2003, s6, s16 to s18, Sch 1 cl 2](https://www.legislation.gov.au/C2004A01214/2016-03-10/2016-03-10/text/original/epub/OEBPS/document_1/document_1.html), [ACMA: Latitude A$3.96M](https://www.acma.gov.au/articles/2026-04/latitude-finance-pays-396m-more-spam-breaches), [OAIC: Children's Online Privacy Code](https://www.oaic.gov.au/privacy/privacy-registers/privacy-codes/childrens-online-privacy-code), [OAIC: exposure draft](https://www.oaic.gov.au/news/media-centre/oaic-releases-exposure-draft-of-the-childrens-online-privacy-code), [MinterEllison: 2024 Act in effect](https://www.minterellison.com/articles/privacy-and-other-legislation-amendment-act-2024-now-in-effect).
