# MUSIA – English story-illustration annotation site

A small website where annotators rate each team's illustrations for the English test stories.
It runs for free on **GitHub Pages**. Ratings go to a **Google Sheet** you own.

- **Runs included:** the 8 submissions uploaded by `irel.iitbhu@gmail.com` to *Upload Submission File (.zip file) (File responses)*. These are the same runs as in the existing *MUSIA Evaluation* sheet. See `config/runs.json`.
- **Stories:** the 39 English test stories listed in `config/story_list.txt`.
- **Criteria:** 1–5 for **Visual quality**, **Relevance** and **Consistency**, the same as the existing sheet.
- **Blind review:** annotators see "System A, B, C…". The order is shuffled for every story and every annotator. Run names only appear in the Google Sheet and in exports.

```
docs/                 the website (index.html, app.js, style.css, config.js)
docs/data/            built automatically: manifest.json + compressed images
scripts/prepare_data.py   downloads the zips from Drive and builds docs/data
scripts/merge_csv.py      turns downloaded CSVs into the "MUSIA Evaluation" layout + summary
apps_script/Code.gs       Google Sheet backend
config/runs.json          the 8 runs (Drive file IDs)
config/story_list.txt     which stories to annotate
config/stories/           put eng_story_XXXX.txt story texts here
```

---

## Setup (about 15 minutes, one time)

### 1. Put the repo on GitHub
Create a new repository, for example `irel-iitbhu/musia-annotation`, and push this folder to it.

```bash
cd musia-annotate
git init && git add . && git commit -m "MUSIA annotation site"
git branch -M main
git remote add origin https://github.com/<you>/musia-annotation.git
git push -u origin main
```

### 2. Story texts: add the password as a secret
The English test stories are already in the repo as `config/English_Testing.zip`. The zip stays encrypted. The build workflow unlocks it using a repository secret, so the password is never written into the repo.

Go to **Settings → Secrets and variables → Actions → New repository secret**. Name it `STORIES_ZIP_PASSWORD` and set the value to the zip password.

The zip has stories for all 39 annotated stories. It also has `eng_story_0001`, which no team submitted, so the site leaves it out.

> Once deployed, the story texts and images can be read by anyone who has the site URL.

### 3. Turn on Pages and build
1. Go to **Settings → Pages → Source** and choose **GitHub Actions**.
2. Go to **Actions → "Build data & deploy annotation site" → Run workflow**.

The workflow downloads the 8 team zips from Drive. It keeps only the English images, shrinks them to 768 px JPEG and publishes the site. Your site will be at `https://<you>.github.io/musia-annotation/`.

> The zips are downloaded with their Drive IDs, so they must stay shared as **anyone with the link can view**. They are already shared that way.
> Sometimes Google refuses to serve large files to GitHub's servers. If that happens, build the data on your own computer instead:
> ```bash
> pip install gdown pillow
> python scripts/prepare_data.py --story-list config/story_list.txt
> git add -f docs/data && git commit -m "data" && git push
> ```
> If the zips are already downloaded, add `--zips-dir <folder>` and the script will use them. When `docs/data/manifest.json` is committed, the workflow uses it and skips the download.

### 4. Connect the Google Sheet (so ratings are collected centrally)
1. Create a new Google Sheet, for example *MUSIA 2025 English – human eval*.
2. Open **Extensions → Apps Script**, delete the sample code and paste in `apps_script/Code.gs`. Save.
3. Click **Deploy → New deployment → Web app**. Set *Execute as* to **Me** and *Who has access* to **Anyone**. Click Deploy and authorize.
4. Copy the URL that ends in `/exec` into `docs/config.js`:
   ```js
   appsScriptUrl: "https://script.google.com/macros/s/AKfy.../exec",
   ```
5. Commit and push. The site redeploys automatically.

Each time an annotator clicks **Save & next story**, one row per system is written to the sheet's `ratings` tab. If an annotator saves the same story again, the old rows are replaced. When an annotator opens the site with the same name on another device, their ratings are reloaded.

Without step 4 the site still works. Ratings are then kept in each annotator's browser, and they send you the file from **Download CSV**.

---

## Sending it to annotators
Share the Pages URL. Each annotator enters their name and starts.

- To skip the name screen, add it to the link: `https://…/musia-annotation/?annotator=Ishita%20Mandal`
- To give someone only some stories, set `assignments` in `docs/config.js`:
  ```js
  assignments: { "ishita mandal": ["eng_story_0006", "eng_story_0011"] }
  ```
- If a system has no images for a story, the site fills in 1/1/1 automatically. The annotator can still change it. To turn this off, set `autoScoreMissing: false`.

## Getting the results
- **Google Sheet:** click the **MUSIA → Build evaluation tabs** menu. It creates one tab per annotator in the same layout as the existing *MUSIA Evaluation* sheet. It also creates a `summary` tab with the mean score per run and criterion.
- **CSV files:** run `python scripts/merge_csv.py path/to/*.csv --out out`. This writes `out/eval_<annotator>.csv` in the same layout, plus `out/summary.csv`.

## Changing things
- **Different stories:** edit `config/story_list.txt`. To use every English story found, run the workflow with *all_stories* ticked.
- **Add or remove a run:** edit `config/runs.json` and `RUN_NAMES` in `Code.gs`. Then redeploy the Apps Script as a new version.
- **Wording or criteria:** change the `CRITERIA` list at the top of `docs/app.js`.
