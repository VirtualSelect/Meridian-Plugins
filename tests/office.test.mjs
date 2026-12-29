import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import plan from '../docs/office-tools.json' with { type: 'json' };

test('office roadmap stays separate from installable SDK 1 records', async () => {
  assert.equal(plan.status, 'preview');
  assert.equal(plan.schema, 1);
  assert.deepEqual(Object.keys(plan.tools).sort(), ['document-ai', 'document-converter', 'document-translator', 'image-tools', 'ocr', 'pdf-tools']);
  const catalog = await readFile(new URL('../catalog/v1.preview.json', import.meta.url), 'utf8');
  for (const [tool, actions] of Object.entries(plan.tools)) {
    assert(!catalog.includes('"' + tool + '"'));
    assert.match(await readFile(new URL('../' + tool + '/README.md', import.meta.url), 'utf8'), /预览/);
    assert(actions.length);
    assert.equal(new Set(actions.map(a => a.id)).size, actions.length);
    for (const { id, phase, runsOn, from, to } of actions) {
      assert.match(id, /^[a-z]+(-[a-z]+)*$/);
      assert(['P0-A', 'P0-B', 'P1', 'P2'].includes(phase), id);
      for (const list of [runsOn, from, to]) {
        assert(Array.isArray(list) && list.length && new Set(list).size === list.length, id);
        for (const item of list) assert.match(item, /^[a-z]+$/, id);
      }
      if (tool === 'document-ai') {
        assert.deepEqual(runsOn, ['model']);
        assert.deepEqual(from, ['txt']);
        assert.equal(phase, 'P2');
      } else {
        assert(runsOn.every(place => ['desktop', 'server', 'browser'].includes(place)), id);
      }
      if (phase === 'P0-A') assert.deepEqual(runsOn, ['browser']);
    }
  }
});
