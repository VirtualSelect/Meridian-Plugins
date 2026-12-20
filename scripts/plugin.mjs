import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validate, validateListing, validId, requireThat } from './validate.mjs';

const base = join(import.meta.dirname, '..', 'plugins');
const names = ['README.md', 'listing.json', 'plugin.json', 'records.json'];
const json = data => JSON.stringify(data, null, 2) + '\n';
const host = process.env.MERIDIAN_HOST_VERSION ?? '1.9.0';

function init(id, title) {
  requireThat(validId(id), '编号应使用 ext- 前缀及小写字母开头，最多 40 个字符');
  const spec = { id, title, sdk: 1, version: '1.0.0', minHost: host, type: 'task',
    channels: ['tasks'], mapping: { id: 'key', title: 'subject' } };
  const rows = [{ key: 'T-01', subject: '核对演示文档' }];
  validate(spec, rows, host);
  const path = join(base, id);
  mkdirSync(path);
  const write = (name, content) => writeFileSync(join(path, name), content, { flag: 'wx' });
  write('plugin.json', json(spec));
  write('records.json', json(rows));
  write('listing.json', json({ category: '效率', maintainer: null, license: null }));
  write('README.md', '# ' + id + '\n\n请补充接入步骤、字段映射、权限理由和预期结果。\n');
  console.log('已生成 plugins/' + id);
}

function check(id) {
  requireThat(validId(id), '插件目录命名无效');
  const dir = join(base, id);
  requireThat(lstatSync(dir).isDirectory(), '需要真实插件目录');
  const files = readdirSync(dir);
  requireThat(files.length === names.length && names.every(name => files.includes(name)), '请按投稿模板仅保留四个文件');
  const contents = {};
  for (const name of names) {
    const path = join(dir, name);
    const info = lstatSync(path);
    requireThat(info.isFile() && info.size > 0 && info.size <= 1048576, name + ' 应为 1 MiB 以内的非空普通文件');
    contents[name] = readFileSync(path);
  }
  function parse(name) {
    try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(contents[name])); }
    catch { throw Error(name + ' 需要 UTF-8 JSON'); }
  }
  const spec = parse('plugin.json');
  const listing = parse('listing.json');
  validate(spec, parse('records.json'), host);
  validateListing(listing);
  requireThat(spec.id === id, '清单 ID 与目录不一致');
  const { title, version, minHost, maxHost, sdk, channels, navigation = true } = spec;
  const sha256 = createHash('sha256').update(contents['plugin.json']).digest('hex');
  return { id, title, kind: 'declarative', ...listing, version, sdk, minHost, maxHost, channels, navigation,
    path: 'plugins/' + id + '/plugin.json', sha256 };
}

try {
  const [command, id, title, ...rest] = process.argv.slice(2);
  if (command === 'init' && title !== undefined && !rest.length) init(id, title);
  else if ((command === 'check' || command === 'catalog') && title === undefined &&
      (command !== 'catalog' || id === undefined)) {
    const entries = (id === undefined ? readdirSync(base).filter(name => name !== '.DS_Store').sort() : [id]).map(value => {
      try { return check(value); }
      catch (error) { throw Error((validId(value) ? value : '未知目录') + ' · ' + (error.code ?? error.message)); }
    });
    requireThat(entries.length > 0, '未发现插件');
    if (command === 'catalog') process.stdout.write(json({ format: 1, previewOnly: true, targetHost: host, entries }));
    else for (const item of entries) console.log(item.id + ' v' + item.version + ' · SDK ' + item.sdk + ' · 目标 ' + host + ' · 通过');
  } else throw Error('node scripts/plugin.mjs init <编号> <名称> | check [编号] | catalog');
} catch (error) {
  console.error(error.code === 'EEXIST' ? '目标已存在，未覆盖' : error.code ?? error.message);
  process.exitCode = 1;
}
