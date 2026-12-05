# Publishing from Google Drive

Mithila writes articles the way she already does, as **Word files (.docx) or Google Docs**, in her
Google Drive folder. The website notices changes within about 5–10 minutes (see "Fast publishing" below) and checks the **Publish** folder inside it:

```
Mithila's articles folder               (DRIVE_FOLDER_ID points here)
├── drafts, notes, anything else          ← never read by the website
├── Profile/                              ← your name, role, "about" text and photo
│   ├── Profile (Google Doc)
│   └── photo.jpg
└── Publish/
    ├── Politics/
    ├── Society/
    │   ├── bidi-workers.docx             ← a file here is live on the site
    │   └── बिडी कामगार.docx              ← same date + same folder → linked as the Marathi version
    ├── Education & Development/
    ├── Ground Stories/
    └── Ideas & Books/
```

- **To publish:** drag the file into the right section folder inside **Publish**.
- **To update:** edit the file in place. Changes appear on the next check.
- **To take down:** drag the file out of Publish, or delete it.
- **Something missing?** Open `/sync-status/` on the website (e.g. https://mithilaraut.org.in/sync-status/).
  It lists every file in Publish that couldn't be published, and why.

- **Your profile:** open **Profile → Profile** and edit the right-hand column (name, role, "About" in English and
  Marathi). For your photo, put a JPG or PNG in the **Profile** folder; the newest one is used, cropped to a circle,
  and its location data removed. Delete the photo to show your initials instead.

---

## For Mithila: how to write an article so the website understands it

Write it exactly like the bidi workers article:

1. **Title**: the first line, as a heading (Word: *Heading 1* or *Title* style) or simply in **bold**.
2. **Main photo**: put it right under the title. It becomes the large photo at the top and the image shown
   when the article is shared on WhatsApp.
3. **Your name** on its own line, then **the date** on its own line, e.g. `1st December 2026`, `1/12/2026` or `१ डिसेंबर २०२६`.
4. **The article.** Subheadings (*Heading 2* style, or a short line in bold), bold, italic, links, lists,
   more photos, quotes and footnotes all carry over.
5. **References** (or *Sources* / *संदर्भ*) on its own line, then one source per paragraph with its link.
   This becomes the "Sources" box at the end of the article.

The website works out the rest:

| Detail | Where it comes from |
|---|---|
| Section | the folder the file is in |
| Language | detected automatically (Marathi if the text is mostly Devanagari) |
| Summary | the first paragraph (shown on the home page and in WhatsApp previews) |
| Web address | from the English title. A Marathi version gets the same address when it has **the same date and sits in the same folder** as the English one. |
| English ↔ Marathi link | automatic when they share a web address (see above). If you have two articles with the same date in one folder, put each pair in its own subfolder instead, e.g. `Publish/Society/Bidi workers/`. The subfolder name becomes the web address. |

Tips:
- Old `.doc` files and PDFs can't be published. Save them as `.docx` (Word: File → Save As) or open them as a Google Doc.
- Get consent before publishing photos of people. Location data inside photos is removed automatically.
- For Google Docs, unaccepted suggested edits are **not** published.
- **Taking an article down removes it from the website, but the website's code is public on GitHub and keeps
  its history.** Publish only what you are prepared to have on record.

---

## One-time setup (done once by whoever manages the site)

The website reads the folder with a Google **service account**: a robot Google account that can only
*view* what is shared with it. Its key is stored as a GitHub secret and never appears in the code.

> Use a personal Google account for steps 1–2. Work or school accounts often block creating
> service-account keys or sharing with accounts outside the organisation.

### 1. Create the Google Cloud project and turn on the APIs
1. Go to <https://console.cloud.google.com/>. Use the project picker → **New project** → name it `the-public-lens` → **Create**.
2. **APIs & Services → Library**: enable **Google Drive API** and **Google Docs API**.

### 2. Create the service account and its key
1. **IAM & Admin → Service Accounts → Create service account**, name it `docs-sync`, then click **Create and continue → Done**.
2. Open it → **Keys → Add key → Create new key → JSON**. A `.json` file downloads.
3. Note its email (the `client_email` in the file), e.g. `docs-sync@the-public-lens-xxxx.iam.gserviceaccount.com`.

### 3. Share Mithila's articles folder with it
In Google Drive, right-click the articles folder → **Share**, add the service account email as **Viewer**,
untick "Notify people", then click **Share**. Then check the sharing list: the `…iam.gserviceaccount.com` address must be listed.

### 4. Give the key and the folder to GitHub
GitHub repo → **Settings → Secrets and variables → Actions**:
- **Secrets** tab → **New repository secret**: name `GOOGLE_SERVICE_ACCOUNT`, value = the whole contents of the `.json` file.
- **Variables** tab → **New repository variable**: name `DRIVE_FOLDER_ID`, value = the part of the folder's URL after `/folders/`.

Afterwards, delete the downloaded `.json` file from your computer.

### 5. Test
GitHub → **Actions → Sync articles from Google Drive → Run workflow**. The log shows
`Signed in to Google as …` and `Found N file(s) in Publish`. When something changes, the **Publish website**
workflow starts by itself and the site updates about a minute later.

### 6. Fast publishing (optional, recommended)
GitHub's 15-minute schedule often runs hours late. A small Google Apps Script in Mithila's account
(`scripts/apps-script/watch-drive.gs`) checks Publish and Profile every 5 minutes and starts the sync as soon as
something changed and has been quiet for 2 minutes.
1. GitHub → Settings → Developer settings → Fine-grained tokens → **Generate new token**: repository
   `dev348/the-public-lens` only, permission **Actions: Read and write** only, expiry 1 year. Copy it.
2. In the Apps Script project "Public Lens publisher" (script.google.com, Mithila's account):
   Project Settings → Script properties → add `GITHUB_TOKEN` = the token.
3. Editor → choose `setup` → **Run** → allow access. Done. Renew the token before it expires.

---

## How it behaves (for the maintainer)

- **What runs:** `.github/workflows/sync-google-docs.yml` runs every 15 minutes and on demand, using `scripts/sync-drive.mjs`
  (Word → Markdown: `docx-to-md.mjs`; Google Docs → Markdown: `gdocs-to-md.mjs`; details: `article-meta.mjs`).
  Results are committed to `src/content/gdocs/` and `public/uploads/gdocs/`, then the deploy workflow is started.
- **Not set up yet?** The workflow prints a notice and exits successfully, so there are no failure emails.
- **Privacy:** only the Publish folder is read. Nothing outside it is downloaded or logged.
  GitHub Actions logs of a public repo are public. They name only files inside Publish.
- **Safety:** if Publish suddenly looks empty (for example, sharing was removed), or a run would take down more than 3 articles
  at once, the sync stops and changes nothing. To take down many articles on purpose, run the workflow by hand with
  **"Allow removing many articles"** ticked.
- **Failures:** if a file or photo can't be read, the last good version stays online and the problem appears on `/sync-status/`.
- **Photos:** resized to at most 1600px wide, saved as JPEG, all metadata (including GPS) removed.
- **Optional details table:** a two-column table at the very top (Title, Web address, Language, Date, Author, Summary,
  Main photo, Photo description, Photo credit, Featured) overrides the detected values.
- **Pages CMS** articles live in `src/content/articles/` and are never touched by the sync.
- **GitHub pauses scheduled workflows** in public repos after 60 days without activity. If the site stops updating
  after a long break, go to **Actions → Sync articles from Google Drive → Enable workflow**.
- **Offline test with real files:**
  ```bash
  node scripts/fixtures/make-fixtures.mjs /tmp/fx english.docx marathi.docx && node scripts/sync-drive.mjs --fixture /tmp/fx
  ```
  This writes test articles into `src/content/gdocs/`. Delete them afterwards.
