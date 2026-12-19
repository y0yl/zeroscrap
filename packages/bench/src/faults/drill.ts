/** 从 Excellon 文本里删掉指定位置的单孔。坐标带小数点、单位 mm（4.1.128 导出的格式）。 */
export function removeHoles(
  text: string,
  holes: readonly { x_mm: number; y_mm: number }[],
  toleranceMm = 0.01,
): { text: string; removed: number[] } {
  if (!/^METRIC/m.test(text)) throw new Error('只支持公制钻孔文件');
  const removed = holes.map(() => 0);
  let x = NaN,
    y = NaN;
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    const m = /^(?:X(-?\d+\.?\d*))?(?:Y(-?\d+\.?\d*))?\s*$/.exec(line);
    if (!m || (m[1] === undefined && m[2] === undefined)) {
      kept.push(line);
      continue;
    }
    if (m[1] !== undefined) x = Number(m[1]);
    if (m[2] !== undefined) y = Number(m[2]);
    const hit = holes.findIndex((h) => Math.hypot(h.x_mm - x, h.y_mm - y) <= toleranceMm);
    if (hit < 0) {
      // 删掉一行后，后面省略的坐标会接错，所以保留的行都写全两个坐标。
      kept.push(`X${x}Y${y}${line.endsWith('\r') ? '\r' : ''}`);
    } else removed[hit]!++;
  }
  return { text: kept.join('\n'), removed };
}
