import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { docxFilename, headerText, markdownToDocx } from '../src/docx';

const MD = `# Proposal: Acme portal

## Background
Acme wants **faster onboarding** and *fewer* manual steps. R&D & Ops agree.

## Scope
1. Customer portal
2. Status tracking
   - Reject flow fix
- Reporting

| Item | Estimate |
| --- | --- |
| Portal | 6 weeks |

See [the brief](https://example.com/brief).
`;

async function documentXml(buf: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  return zip.file('word/document.xml')!.async('string');
}

test('renders a valid .docx with the title block and body content', async () => {
  const buf = await markdownToDocx(MD, { title: 'Proposal: Acme portal', subtitle: 'Draft for review', date: '2026-11-24' });
  assert.equal(buf.subarray(0, 2).toString(), 'PK'); // a zip container
  const xml = await documentXml(buf);
  for (const text of ['Proposal: Acme portal', 'Draft for review', '2026-11-24', 'Background', 'faster onboarding', 'Customer portal', 'Reject flow fix', 'Portal', '6 weeks', 'the brief']) {
    assert.ok(xml.includes(text), `missing "${text}"`);
  }
  assert.ok(xml.includes('R&amp;D &amp; Ops'));
  assert.ok(!xml.includes('&amp;amp;'));
  assert.equal(xml.split('Proposal: Acme portal').length - 1, 1);
  assert.ok(xml.includes('<w:b/>'));
  assert.ok(xml.includes('<w:tbl>'));
  assert.ok(xml.includes('w:hyperlink'));
});

test('the page header shows the title and version', async () => {
  const buf = await markdownToDocx(MD, { title: 'Proposal: Acme portal', subtitle: 'Prepared by Nova', version: '1.2.0' });
  const zip = await JSZip.loadAsync(buf);
  const headers = await Promise.all(
    Object.keys(zip.files).filter((f) => /^word\/header\d*\.xml$/.test(f)).map((f) => zip.file(f)!.async('string')),
  );
  assert.ok(headers.some((h) => h.includes('Proposal • Acme portal • v1.2.0')), 'header text missing');
  assert.ok(!(await documentXml(buf)).includes('Draft for review'));
});

test('headerText reads "type • name • version"', () => {
  assert.equal(headerText({ title: 'Proposal: Acme portal', version: '1.0.0' }), 'Proposal • Acme portal • v1.0.0');
  assert.equal(headerText({ title: 'BRS:Acme', version: 'v2.1.0' }), 'BRS • Acme • v2.1.0');
  assert.equal(headerText({ title: 'Technical design: Portal: phase 2', version: '1.1.0' }), 'Technical design • Portal: phase 2 • v1.1.0');
  assert.equal(headerText({ title: 'Acme onboarding', version: '1.0.0' }), 'Acme onboarding • v1.0.0');
  assert.equal(headerText({ title: ' Proposal: Acme ' }), 'Proposal • Acme');
});

test('task-list items keep a box (open questions)', async () => {
  const xml = await documentXml(await markdownToDocx('### Open questions\n- [ ] Who signs off?\n- [x] Budget confirmed\n', { title: 'T' }));
  assert.ok(xml.includes('☐ '), 'empty box');
  assert.ok(xml.includes('☑ '), 'ticked box');
  assert.ok(xml.includes('Who signs off?'));
});

test('docxFilename makes a safe file name', () => {
  assert.equal(docxFilename('Proposal: Acme / Portal?'), 'Proposal Acme Portal.docx');
  assert.equal(docxFilename('***'), 'document.docx');
});
