import { test } from 'node:test';
import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { playbookReader } from '../src/playbooks';
import { markdownToDocx } from '../src/docx';

const read = playbookReader();

test('the proposal and BRS playbooks exist and have structure, checklist and rules', () => {
  for (const type of ['proposal', 'brs']) {
    const text = read(type);
    assert.ok(text, `${type} playbook missing`);
    for (const part of ['## Title', '## Structure', '## Information this document needs', '## Drafting rules', 'Required:']) {
      assert.ok(text!.includes(part), `${type} playbook has no "${part}"`);
    }
  }
  assert.match(read('proposal')!, /# Proposal: <Client>/);
  assert.match(read('brs')!, /# BRS: <Client>/);
});

test('unknown or unsafe playbook names return null', () => {
  assert.equal(read('tech-spec'), null);
  for (const bad of ['../package', 'BRS', 'brs.md', '', 'a/b']) assert.equal(read(bad), null, bad);
});

test("each playbook's document skeleton renders to .docx (tables, task lists, headings)", async () => {
  for (const type of ['proposal', 'brs']) {
    const text = read(type)!;
    const body = text.slice(text.indexOf('## Structure'), text.indexOf('## Information this document needs'));
    const buf = await markdownToDocx(body, { title: `Sample ${type}`, version: '1.0.0' });
    const xml = await (await JSZip.loadAsync(buf)).file('word/document.xml')!.async('string');
    assert.ok(xml.includes('<w:tbl>'), `${type}: tables rendered`);
    assert.ok(!xml.includes('[object Object]'), `${type}: no unrendered tokens`);
  }
});
