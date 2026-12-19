import type { AssemblyFault } from './assembly.ts';

// docs/formats.md §3、§4。保留 BOM 头、原换行和未修改的单元格（包括坐标表的双引号）。
function table(bytes: Uint8Array, name: string) {
  const text = Buffer.from(bytes).toString('utf16le');
  if (bytes.length % 2 || !text.startsWith('\ufeff'))
    throw new Error(name + ' 需要带 BOM 的 UTF-16LE');
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.slice(1).split(newline);
  const header = lines[0]!.split('\t');
  const column = (label: string) => {
    const i = header.indexOf(label);
    if (i < 0) throw new Error(name + ' 第 1 行缺少 ' + label);
    return i;
  };
  const encode = () => Buffer.from('\ufeff' + lines.join(newline), 'utf16le');
  return { lines, column, encode };
}

export function editPlacements(bytes: Uint8Array, faults: readonly AssemblyFault[]) {
  const { lines, column, encode } = table(bytes, 'pnp.csv');
  const ref = column('Designator');
  for (const fault of faults) {
    const i = lines.findIndex((line) => line.split('\t')[ref] === '"' + fault.ref + '"');
    if (i < 1) throw new Error('坐标文件缺少 ' + fault.ref);
    const cells = lines[i]!.split('\t');
    const read = (label: string) => cells[column(label)]!.slice(1, -1);
    const set = (label: string, value: string | number) => {
      cells[column(label)] = '"' + value + '"';
    };
    // 角度、面别分别模拟单列填错，保留原始落点和 1 脚作为独立依据。
    // 平移模拟整件错位，三组坐标的 X 同加 0.5 mm，保持相对位置和 Y 不变。
    if (fault.kind === 'side') set('Layer', read('Layer') === 'T' ? 'B' : 'T');
    else if (fault.kind === 'offset') {
      for (const key of ['Mid X', 'Ref X', 'Pad X']) {
        const value = read(key);
        if (!/^-?\d+(?:\.\d+)?mm$/.test(value))
          throw new Error('pnp.csv 第 ' + (i + 1) + ' 行 ' + key + ' 不是 mm 坐标');
        set(key, (Math.round(parseFloat(value) * 1e6) + 500000) / 1e6 + 'mm');
      }
    } else if (fault.kind === 'rotate_90' || fault.kind === 'rotate_180')
      set('Rotation', (Number(read('Rotation')) + (fault.kind === 'rotate_90' ? 90 : 180)) % 360);
    else throw new Error('未知坐标故障 ' + fault.kind);
    lines[i] = cells.join('\t');
  }
  return encode();
}

export function editBom(bytes: Uint8Array, faults: readonly AssemblyFault[]) {
  const { lines, column, encode } = table(bytes, 'bom.csv');
  const ref = column('Designator'),
    qty = column('Quantity'),
    fp = column('Footprint');
  const setRefs = (cells: string[], refs: string[]) => {
    cells[ref] = refs.join(',');
    cells[qty] = String(refs.length);
    return cells.join('\t');
  };
  for (const fault of faults) {
    const i = lines.findIndex((line) =>
      line
        .split('\t')
        [ref]?.split(',')
        .includes(fault.donor ?? fault.ref),
    );
    if (i < 1) throw new Error('BOM 缺少 ' + (fault.donor ?? fault.ref));
    const cells = lines[i]!.split('\t');
    const refs = cells[ref]!.split(',');
    const rest = refs.filter((r) => r !== fault.ref);
    if (fault.kind === 'extra_ref') lines[i] = setRefs(cells, [...refs, fault.ref]);
    else if (fault.kind === 'missing_ref') {
      if (rest.length) lines[i] = setRefs(cells, rest);
      else lines.splice(i, 1);
    } else if (fault.kind === 'footprint') {
      // 合并行只拆出目标位号，沿用其余物料字段，原行和新行各自重算数量。
      if (rest.length) {
        lines[i] = setRefs([...cells], rest);
        const no = column('No.');
        cells[no] = String(1 + Math.max(...lines.map((line) => Number(line.split('\t')[no]) || 0)));
      }
      cells[fp] += '_ALT';
      lines.splice(i + Number(rest.length > 0), rest.length ? 0 : 1, setRefs(cells, [fault.ref]));
    } else throw new Error('未知 BOM 故障 ' + fault.kind);
  }
  return encode();
}

// docs/formats.md §1。D03 仅删闪绘本身，G54Dnn 仍供后续闪绘使用。区域连同边界一起删。
export function removeOpening(text: string, line: number) {
  const lines = text.split('\n');
  const start = line - 1;
  const command = lines[start]?.trim();
  let end = start;
  if (command === 'G36*') {
    end = lines.findIndex((s, i) => i > start && s.trim() === 'G37*');
    if (end < 0) throw new Error('钢网第 ' + line + ' 行区域没有 G37');
  } else if (!/^(?:G01)?X-?\d+Y-?\d+D03\*$/.test(command ?? ''))
    throw new Error('钢网第 ' + line + ' 行不是独立开口');
  lines.splice(start, end - start + 1);
  return lines.join('\n');
}

// 在文件末尾画 0.6 mm 正方形，不依赖当前光圈，也不改变后续开口的绘制状态。
export function addOpening(text: string, at: { x_mm: number; y_mm: number }) {
  if (!text.includes('%FSLAX45Y45*%') || !text.includes('%MOMM*%') || !/^M02\*\r?$/m.test(text))
    throw new Error('钢网需要完整的 4.5 公制 Gerber');
  const x = Math.round(at.x_mm * 1e5),
    y = Math.round(at.y_mm * 1e5),
    r = 30000;
  const points = [
    [x - r, y - r],
    [x + r, y - r],
    [x + r, y + r],
    [x - r, y + r],
    [x - r, y - r],
  ];
  const path = points.map(([a, b], i) => 'G01X' + a + 'Y' + b + (i ? 'D01*' : 'D02*'));
  return text.replace(
    /^M02\*/m,
    ['G36*', ...path, 'G37*', 'M02*'].join(text.includes('\r\n') ? '\r\n' : '\n'),
  );
}
