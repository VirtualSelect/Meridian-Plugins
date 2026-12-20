import { execFileSync } from 'node:child_process';
import { createHash, createPrivateKey, sign, verify } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validId, requireThat as check, validate, validateListing } from './validate.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = resolve(root, 'catalog/v1.json');
const trust = readFileSync(resolve(root, 'catalog/trust.pub'));
const bytes = obj => Buffer.from(JSON.stringify(obj));
const digest = text => createHash('sha256').update(text).digest('hex');
const git = (...parts) => execFileSync('git', parts, { cwd: root, encoding: 'utf8', maxBuffer: 2 ** 21 });
const text = v => typeof v === 'string' && !!v.trim() && v.length <= 300 && !/[\x00-\x1f]/.test(v);
function verifyFile(envelope) {
  check(verify(null, bytes(envelope.signed), trust, Buffer.from(envelope.signature, 'base64')), '目录签名不匹配');
  return envelope.signed;
}

function release(keyPath) {
  check(keyPath && isAbsolute(keyPath) && relative(root,keyPath).startsWith('..'), '请指定仓库外的私钥绝对路径');
  check(!git('status', '--porcelain').trim(), '先审核、提交变更，再从干净的检出签发');
  const commit = git('rev-parse', 'HEAD').trim();
  const read = file => git('show', commit + ':' + file);
  const previous = existsSync(output) ? verifyFile(JSON.parse(read('catalog/v1.json'))) : null;
  const {plugins, revoked} = JSON.parse(read('catalog/approved.json'));
  const unique = new Set();
  for (const item of revoked) {
    check(validId(item.id) && /^\d+\.\d+\.\d+$/.test(item.version) && text(item.reason), '请检查撤销列表');
  }
  check(revoked.length <= 2000 && (previous?.revoked ?? []).every(old =>
    revoked.some(item => item.id === old.id && item.version === old.version)), '请保留已撤销的全部版本并检查列表上限');
  const entries = plugins.map(({ id, version, source, changes, sha256 }) => {
    check(validId(id) && !unique.has(id) && ['official','community'].includes(source) && text(changes), '请检查审核清单');
    unique.add(id);
    const path = 'plugins/' + id + '/';
    const manifest = read(path + 'plugin.json');
    const spec = JSON.parse(manifest);
    const meta = JSON.parse(read(path + 'listing.json'));
    validate(spec, JSON.parse(read(path + 'records.json')), process.env.MERIDIAN_HOST_VERSION || '1.9.0');
    validateListing(meta);
    check(meta.maintainer && meta.license && id === spec.id && version === spec.version && sha256 === digest(manifest),
      '请核对版本、摘要、维护者和许可证 · ' + id);
    check(!revoked.some(r => r.id === id && r.version === version), '不可重复发布撤销版本');
    const old = previous?.entries.find(item => JSON.parse(item.manifest).id === id);
    if (old) {
      const before = JSON.parse(old.manifest).version;
      check(before === version ? old.sha256 === sha256 : version.localeCompare(before, 'en', { numeric: true }) > 0,
        '同版本清单不可替换，版本不可倒退');
    }
    return { source, ...meta, changes, sha256, manifest };
  });
  const issued = new Date();
  const signed = { format: 1, sequence: (previous?.sequence || 0) + 1, commit,
    issued: issued.toISOString(), expires: new Date(+issued + 180 * 86400000).toISOString(), entries, revoked };
  const key = createPrivateKey(readFileSync(keyPath));
  check(key.asymmetricKeyType === 'ed25519', '需要 Ed25519 发布密钥');
  const envelope = { signed, signature: sign(null, bytes(signed), key).toString('base64') };
  verifyFile(envelope);
  const encoded = JSON.stringify(envelope, null, 2) + '\n';
  check(Buffer.byteLength(encoded) <= 2 ** 20 && entries.length <= 250, '超出目录上限');
  writeFileSync(output, encoded);
  return signed;
}

try {
  const [action, file] = process.argv.slice(2);
  check(['sign','verify'].includes(action), 'node scripts/release.mjs sign <私钥路径> | verify');
  const signed = action === 'sign' ? release(file) : verifyFile(JSON.parse(readFileSync(output)));
  check(Date.parse(signed.expires) > Date.now(), '目录已到期');
  console.log('已验证目录 #' + signed.sequence + ' · ' + signed.entries.length + ' 款插件 · 到期 ' + signed.expires);
} catch (error) {
  console.error(error.code || error.message);
  process.exitCode = 1;
}
