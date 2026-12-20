import schema from '../schemas/plugin.v1.schema.json' with { type: 'json' };

const fields = schema.properties;
const versionPattern = new RegExp(schema.$defs.version.pattern);
const object = v => !!v && typeof v === 'object' && !Array.isArray(v);
const label = (s, n) => typeof s === 'string' && s.length <= n && !!s.trim() && !/[\x00-\x1f]/.test(s);
export function requireThat(condition, reason) {
  if (!condition) throw Error(reason);
}
export function validId(id) {
  return typeof id === 'string' && new RegExp(fields.id.pattern).test(id);
}
function version(s) {
  requireThat(typeof s === 'string' && versionPattern.test(s), '版本应为三段数字');
  return s.split('.').reduce((total, part) => total * 1000000n + BigInt(part), 0n);
}
export function validate(spec, records, host = '1.9.0') {
  requireThat(object(spec) && schema.required.every(k => Object.hasOwn(spec, k)) &&
    Object.keys(spec).every(k => Object.hasOwn(fields, k)), '清单缺少必要字段或包含不支持的字段');
  requireThat(validId(spec.id) && label(spec.title, 32), '编号或标题无效');
  requireThat(!Object.hasOwn(spec, 'description') || spec.description === '' || label(spec.description, 160), '描述过长或无效');
  requireThat(!Object.hasOwn(spec, 'navigation') || typeof spec.navigation === 'boolean', 'navigation 应为布尔值');
  requireThat(spec.sdk === fields.sdk.const && fields.type.enum.includes(spec.type), 'SDK 或记录类型无效');
  version(spec.version);
  const target = version(host);
  requireThat(version(spec.minHost) <= target && (spec.maxHost === undefined || target <= version(spec.maxHost)),
    '目标工作台版本不在兼容区间内');
  const channels = spec.channels;
  requireThat(Array.isArray(channels) && new Set(channels).size === channels.length &&
    channels.every(k => fields.channels.items.enum.includes(k)) && channels.some(k => k !== 'search'), '渠道无效或重复');
  const mapping = spec.mapping;
  requireThat(object(mapping) && fields.mapping.required.every(k => Object.hasOwn(mapping, k)) &&
    Object.entries(mapping).every(([k, v]) => fields.mapping.propertyNames.enum.includes(k) &&
      label(v, 60) && !fields.mapping.additionalProperties.not.enum.includes(v)), '字段映射无效');
  requireThat(Array.isArray(records) && records.length > 0 && records.length <= 500, '投稿样例需要 1 至 500 条记录');
  const used = new Set();
  for (const [i, row] of records.entries()) {
    const check = (ok, error) => requireThat(ok, '示例第 ' + (i + 1) + ' 条，' + error);
    check(object(row), '需要一条对象记录');
    const read = k => Object.hasOwn(mapping, k) && Object.hasOwn(row, mapping[k]) ? row[mapping[k]] : undefined;
    const text = v => ['string', 'number'].includes(typeof v) ? String(v).trim() : '';
    const key = text(read('id')).slice(0, 1024);
    check(key && text(read('title')), '缺少编号或标题');
    check(!used.has(key), '编号重复');
    used.add(key);
    const status = read('status');
    check(status === undefined || ['todo','doing','blocked','done'].includes(status), '状态无效');
    for (const name of ['startAt', 'updatedAt', 'dueAt', 'completedAt']) {
      const v = read(name);
      if (v === undefined || v === null || v === '') continue;
      const format = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2}))?$/;
      check(typeof v === 'string' && v.length <= 40 && format.test(v) && Number.isFinite(Date.parse(v)) &&
        Number.isFinite(Date.parse(v.slice(0,10))) && new Date(v.slice(0,10)).toISOString().slice(0,10) === v.slice(0,10),
        name + ' 需要真实日期或带时区的时间');
    }
    check(Object.keys(row).every(k => Object.values(mapping).includes(k)), '公开样例请移除未映射的列');
    check(Object.values(row).every(value => ['string','number','boolean'].includes(typeof value)), '公开样例只接受标量');
  }
}

export function validateListing(meta) {
  requireThat(object(meta) && Object.keys(meta).length === 3 && label(meta.category, 30) &&
    ['maintainer', 'license'].every(k => meta[k] === null || label(meta[k], 80)),
    'listing.json 需要 category、maintainer、license。后两项在草案中可为 null');
}
