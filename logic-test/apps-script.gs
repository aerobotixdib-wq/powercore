/**
 * Aerobotix logic test: saves each student's answer sheet to Google Drive.
 *
 * What it does on every submit:
 *   - Makes (once) a Drive folder "Aerobotix Logic Test", with a folder per class inside.
 *   - Saves one Google Doc per student: "<Name> - Class <n> - <date time>".
 *   - Adds one row to the sheet "Aerobotix Logic Test - Results" in the same folder.
 *
 * Setup: paste this into a new Apps Script project, Deploy > New deployment >
 * Web app, Execute as: Me, Who has access: Anyone. Copy the web app URL into
 * SCRIPT_URL in logic-test/index.html.
 */

const ROOT_NAME = 'Aerobotix Logic Test';
const SHEET_NAME = 'Aerobotix Logic Test - Results';

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const s = JSON.parse(e.postData.contents);
    const root = folder_(DriveApp.getRootFolder(), ROOT_NAME);
    const classFolder = folder_(root, 'Class ' + s.cls);

    // One Google Doc per student
    const doc = DocumentApp.create(s.name + ' - Class ' + s.cls + ' - ' + s.submitted);
    const b = doc.getBody();
    b.appendParagraph('Aerobotix Logic Test').setHeading(DocumentApp.ParagraphHeading.TITLE);
    b.appendParagraph('Name: ' + s.name);
    b.appendParagraph('Class: ' + s.cls);
    b.appendParagraph('Submitted: ' + s.submitted);
    b.appendParagraph('Tick-answer score: ' + s.score + ' / ' + s.auto +
      '   (written answers: ' + (s.total - s.auto) + ', mark by hand)').setBold(true);
    b.appendParagraph('');
    s.rows.forEach(function (r) {
      b.appendParagraph(r.n + '. ' + r.q).setBold(true);
      if (r.type === 'written') {
        b.appendParagraph('Written answer: ' + (r.answer || '(no answer)')).setBold(false);
        b.appendParagraph('Mark: ____ / 1').setBold(false);
      } else {
        b.appendParagraph('Answer: ' + r.answer + (r.ok ? '   ✔ correct' : '   ✘ wrong')).setBold(false);
        if (!r.ok) b.appendParagraph('Correct: ' + r.correct).setBold(false);
      }
    });
    doc.saveAndClose();
    const file = DriveApp.getFileById(doc.getId());
    file.moveTo(classFolder);

    // Summary row
    sheet_(root).appendRow([s.submitted, s.name, 'Class ' + s.cls, s.score, s.auto, s.total, file.getUrl()]);

    return ContentService.createTextOutput(JSON.stringify({ ok: true }))
      .setMimeType(ContentService.MimeType.JSON);
  } finally {
    lock.releaseLock();
  }
}

function folder_(parent, name) {
  const it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

function sheet_(root) {
  const it = root.getFilesByName(SHEET_NAME);
  if (it.hasNext()) return SpreadsheetApp.open(it.next()).getSheets()[0];
  const ss = SpreadsheetApp.create(SHEET_NAME);
  DriveApp.getFileById(ss.getId()).moveTo(root);
  const sh = ss.getSheets()[0];
  sh.appendRow(['Submitted', 'Name', 'Class', 'Tick score', 'Tick questions', 'Total questions', 'Answer sheet']);
  sh.setFrozenRows(1);
  return sh;
}

// Run this once from the editor to grant Drive access before deploying.
function testSetup() {
  folder_(DriveApp.getRootFolder(), ROOT_NAME);
}
