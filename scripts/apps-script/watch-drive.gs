/**
 * The Public Lens: publish within minutes of a change in Drive.
 *
 * Runs in Mithila's Google account (script.google.com). Every 5 minutes it looks at the
 * "Publish" and "Profile" folders. When something was added, edited, moved or deleted and has
 * been quiet for 2 minutes (so half-typed edits aren't published), it asks GitHub to run the
 * "Sync articles from Google Drive" workflow. GitHub's own 15-minute schedule stays as a backup.
 *
 * Setup (once):
 *   1. Project Settings (gear) → Script properties → add GITHUB_TOKEN = a fine-grained GitHub token
 *      for dev348/the-public-lens with "Actions: Read and write" only.
 *   2. Select the function "setup" at the top and click Run. Allow access when Google asks.
 */

const REPO = 'dev348/the-public-lens';
const WORKFLOW = 'sync-google-docs.yml';
const ROOT_FOLDER_ID = '1KcLmIwLU7yjxhzFtdeVfE_PjZgxncvWW'; // "Mithila Articles_2026"
const WATCHED = ['publish', 'published', 'प्रकाशित', 'प्रकाशन', 'profile', 'प्रोफाइल', 'प्रोफाईल', 'माझी माहिती'];
const QUIET_MS = 2 * 60 * 1000;

/** Run once: creates the 5-minute timer (and removes old copies of it). */
function setup() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'checkForChanges')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('checkForChanges').timeBased().everyMinutes(5).create();
  checkForChanges();
}

function checkForChanges() {
  const props = PropertiesService.getScriptProperties();
  const { signature, newest } = snapshot_();
  if (signature === props.getProperty('lastSignature')) return; // nothing changed
  if (Date.now() - newest < QUIET_MS) return; // still being edited; check again next time

  const token = props.getProperty('GITHUB_TOKEN');
  if (!token) throw new Error('Add GITHUB_TOKEN under Project Settings → Script properties.');
  const res = UrlFetchApp.fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ ref: 'main' }),
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 204) {
    throw new Error(`GitHub said ${res.getResponseCode()}: ${res.getContentText().slice(0, 200)}`);
  }
  props.setProperty('lastSignature', signature);
  console.log('Changes found in Drive; asked GitHub to publish.');
}

/** A fingerprint of every file (id, folder, last edit) inside the watched folders. */
function snapshot_() {
  const parts = [];
  let newest = 0;
  const walk = (folder, path, depth) => {
    const files = folder.getFiles();
    while (files.hasNext()) {
      const f = files.next();
      const t = f.getLastUpdated().getTime();
      newest = Math.max(newest, t);
      parts.push(`${path}/${f.getId()}@${t}`);
    }
    if (depth > 4) return;
    const subs = folder.getFolders();
    while (subs.hasNext()) {
      const s = subs.next();
      walk(s, `${path}/${s.getId()}`, depth + 1);
    }
  };
  const top = DriveApp.getFolderById(ROOT_FOLDER_ID).getFolders();
  while (top.hasNext()) {
    const f = top.next();
    if (WATCHED.indexOf(f.getName().trim().toLowerCase()) !== -1) walk(f, f.getId(), 0);
  }
  parts.sort();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, parts.join('\n'));
  return { signature: Utilities.base64Encode(digest), newest };
}
