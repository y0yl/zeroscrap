import { critical, isString, object, severities, type Query } from './reports.ts';

const string = { type: 'string' };
const boolean = { type: 'boolean' };
const nullable = { type: ['string', 'null'] };
const integer = { type: 'integer', minimum: 0 };
const array = (items: object) => ({ type: 'array', items });
const strings = array(string);
const record = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
});
const severity = { ...string, enum: severities };
const counts = record({ error: integer, warning: integer, info: integer });
const finding = record({
  id: string,
  code: string,
  severity,
  kind: string,
  message: string,
  layer: nullable,
  at: { anyOf: [{ type: 'null' }, record({ x_mm: { type: 'number' }, y_mm: { type: 'number' } })] },
  nets: strings,
  refs: strings,
  evidence: { type: 'object' },
  hint: string,
});
const findings = array(finding);
const check = record(
  {
    code: string,
    title: string,
    status: { type: 'string', enum: ['pass', 'fail', 'not_run'] },
    counts,
    reason: string,
    coverage: record({ checked: integer, skipped: integer, note: string, noTargets: boolean }, [
      'checked',
      'skipped',
      'note',
    ]),
  },
  ['code', 'title', 'status', 'counts'],
);
const doctorOutput = record({
  liveMode: record({ ready: boolean, reason: string }),
  fileMode: record({ ready: boolean }),
  checks: array(
    record({ id: string, title: string, status: string, detail: string, hint: string }, [
      'id',
      'title',
      'status',
      'detail',
    ]),
  ),
  eda: record({
    executable: nullable,
    version: { type: ['object', 'null'] },
    mode: nullable,
    connected: boolean,
  }),
  projects: array(record({ sessionId: string, origin: string, path: nullable })),
});
const summaryFields = {
  summary: string,
  canOrder: boolean,
  mode: { type: 'string', enum: ['live', 'project', 'file'] },
  counts,
  blocked: strings,
  checks: array(check),
  severityChanges: strings,
  warnings: strings,
  findings,
  findingsPath: string,
  reportPath: string,
};
const checkOutput = record(
  { ...summaryFields, fallbackReason: string },
  Object.keys(summaryFields),
);
const field = (description: string) => ({ ...string, minLength: 1, description });
const limit = { type: 'integer', minimum: 1, maximum: 100, default: 20 };
const inputs = {
  zs_doctor: record({}),
  zs_check: record(
    {
      project: field('工程路径，省略则使用当前工程或离线文件'),
      board: field('工程中的板名，默认第一块'),
      files: { ...array(field('生产文件或目录路径')), minItems: 1 },
      ipc356: field('与 files 同用的 IPC-D-356A 网表路径，无 project 时离线核验'),
      config: field('YAML 配置路径，默认读取当前目录的 zeroscrap.yaml'),
      out: field('报告目录，默认在 runs/check 下新建目录'),
      limit: { ...limit, description: '按严重度返回的前 N 条问题' },
    },
    [],
  ),
  zs_findings: record(
    {
      path: field('zs_check 返回的 findingsPath'),
      code: field('检查代码，如 N1'),
      severity,
      ref: field('位号，如 R1'),
      net: field('网络名，如 GND'),
      offset: { ...integer, default: 0, maximum: Number.MAX_SAFE_INTEGER },
      limit,
    },
    ['path'],
  ),
};

type ToolName = keyof typeof inputs;
function tool(name: ToolName, description: string, success: ReturnType<typeof record>) {
  return {
    name,
    description,
    annotations: { readOnlyHint: true },
    inputSchema: {
      ...inputs[name],
      additionalProperties: false,
      ...(name === 'zs_check' ? { dependentRequired: { ipc356: ['files'] } } : {}),
    },
    outputSchema: {
      type: 'object',
      properties: { ...success.properties, error: string },
      anyOf: [{ required: success.required }, { required: ['error'] }],
    },
  };
}
export const tools = [
  tool(
    'zs_doctor',
    '核验前检查环境。liveMode.ready 为真时可用实时模式，否则查看 reason 和 checks 中的建议，文件模式无需连接编辑器。',
    doctorOutput,
  ),
  tool(
    'zs_check',
    '下单前核验生产包，只读工程并写入本地报告。省略 files 时导出工程，指定 project 和备用 ipc356 时连接失败可转文件模式。文件模式无法执行 N4，不能据此放行。' +
      '仅在 canOrder 为真时建议下单，由用户决定。原级别或当前级别为 error 都阻止放行。关键检查 ' +
      critical.join('、') +
      ' 必须通过。实时和工程模式另需 C3，工程模式还需 F4，配置爬电规则时另需 C1、C2。coverage.noTargets 为真表示已确认无对象，免查该项。blocked 列出阻止放行的关键项，原因见 checks。请同时复核警告、严重度覆盖及其他未执行项。',
    checkOutput,
  ),
  tool(
    'zs_findings',
    '需要定位或查看剩余问题时读取 findings.json。按代码、严重度、位号和网络精确匹配，条件同时生效。offset 从 0 开始，达到 total 时结束。空页不代表核验通过。',
    record({ total: integer, offset: integer, limit: integer, findings }),
  ),
];

export interface CheckArgs {
  files?: string[];
  ipc356?: string;
  board?: string;
  project?: string;
  config?: string;
  out: string;
  limit: number;
}
export type Call =
  | { name: 'zs_doctor' }
  | { name: 'zs_findings'; args: Query }
  | { name: 'zs_check'; args: Omit<CheckArgs, 'out'> & { out?: string } };

const nonempty = (v: unknown) => isString(v) && !!v.trim() && !v.includes('\0');
function valid(value: unknown, schema: Record<string, unknown>): boolean {
  switch (schema.type) {
    case 'string':
      return nonempty(value) && (!Array.isArray(schema.enum) || schema.enum.includes(value));
    case 'integer':
      return (
        typeof value === 'number' &&
        Number.isSafeInteger(value) &&
        value >= Number(schema.minimum) &&
        value <= Number(schema.maximum)
      );
    case 'array':
      return Array.isArray(value) && value.length > 0 && value.every(nonempty);
    default:
      return false;
  }
}

export function parseCall(params: Record<string, unknown>): Call {
  const { name, arguments: args = {} } = params;
  if (!isString(name) || !Object.hasOwn(inputs, name)) throw new Error('未知工具');
  if (!object(args)) throw new Error('arguments 必须是对象');
  const schema = inputs[name as ToolName];
  for (const key of schema.required)
    if (!Object.hasOwn(args, key)) throw new Error('缺少参数 ' + key);
  for (const [key, value] of Object.entries(args)) {
    const rule = schema.properties[key];
    if (!Object.hasOwn(schema.properties, key) || !object(rule) || !valid(value, rule))
      throw new Error('无效参数 ' + key);
  }
  if (name === 'zs_doctor') return { name };
  if (name === 'zs_findings')
    return { name, args: { offset: 0, limit: limit.default, ...args } as Query };
  if (args.ipc356 && !args.files) throw new Error('ipc356 必须与 files 同用');
  return { name: 'zs_check', args: { limit: limit.default, ...args } };
}
