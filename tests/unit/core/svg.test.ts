import { describe, expect, it } from 'vitest';

import { renderSvg, type Polygon, type SvgLayer } from '@zeroscrap/core';

// 纳米坐标，外框 x ∈ [-2, 5] mm，y ∈ [1, 4] mm。非对称三角孔用于验证整体变换。
const board: Polygon = {
  outer: [
    { x: -2_000_000, y: 1_000_000 },
    { x: 5_000_000, y: 1_000_000 },
    { x: 5_000_000, y: 4_000_000 },
    { x: -2_000_000, y: 4_000_000 },
  ],
  holes: [
    [
      { x: 0, y: 2_000_000 },
      { x: 0, y: 3_000_000 },
      { x: 1_000_001, y: 2_000_000 },
    ],
  ],
};
const copper: SvgLayer = { id: 'GTL', kind: 'copper', polygons: [board] };

describe('renderSvg', () => {
  it('输出独立毫米视口，用一个复合路径表示有孔多边形，各层独立分组、配色并保留输入顺序', () => {
    const layers: SvgLayer[] = [copper, { id: 'GTO', kind: 'silk', polygons: [board] }];
    const svg = renderSvg(layers);
    expect(svg).toBe(renderSvg(layers));
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" /);
    expect(svg).toContain('width="8mm" height="4mm" viewBox="0 0 8 4"');
    expect(svg).toContain('fill-rule="evenodd"');
    expect(svg.match(/<path /g)).toHaveLength(2);
    expect(svg).toContain('<path d="M-2 1L5 1L5 4L-2 4ZM0 2L0 3L1.000001 2Z"/>');
    expect(svg.match(/<g id="[^"]+" fill="#\w+">/g)).toEqual([
      '<g id="GTL" fill="#c57b32">',
      '<g id="GTO" fill="#fafaf3">',
    ]);
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('映射左下角到视口左下，底面仅左右翻转且同样 Y 向上', () => {
    const top = renderSvg([copper], { marginMm: 0 });
    const bottom = renderSvg([copper], { marginMm: 0, mirror: true });
    expect(top).toContain('viewBox="0 0 7 3"');
    expect(top).toContain('transform="translate(2 4) scale(1 -1)"');
    expect(bottom).toBe(top.replace('translate(2 4) scale(1 -1)', 'translate(5 4) scale(-1 -1)'));
  });

  it('透明钻孔遮罩同时作用于板材和图层，高亮框在遮罩外并计入视口', () => {
    const svg = renderSvg([copper], {
      profile: board,
      drills: [{ outer: board.holes[0]!, holes: [] }],
      highlights: [{ minX: -3_000_000, minY: 0, maxX: 0, maxY: 1_000_000, title: '检查 <Q1>' }],
    });
    expect(svg).toContain('viewBox="0 0 9 5"');
    expect(svg).toContain('<mask id="zs-drill-mask" maskUnits="userSpaceOnUse"');
    expect(svg).toContain('fill="#fff"/>');
    expect(svg).toContain('<g id="zs-drills" fill="#000"><path d="M0 2L0 3L1.000001 2Z"/>');
    expect(svg).toMatch(
      /<g mask="url\(#zs-drill-mask\)">\s*<g id="zs-profile".*?<\/g>\s*<g id="GTL".*?<\/g>\s*<\/g>\s*<g id="zs-highlights"/,
    );
    expect(svg).toContain('<rect x="-3" y="0" width="3" height="1"><title>检查 &lt;Q1&gt;</title>');
  });

  it('标题与属性转义，非法 XML 字符替换，图层名不能产生额外属性、标签或外部资源', () => {
    const hostile = `A"&'<script>\u0000`;
    const escaped = 'A&quot;&amp;&apos;&lt;script&gt;�';
    const svg = renderSvg([{ ...copper, id: hostile, title: hostile }], { title: hostile });
    expect(svg).toContain(`id="${escaped}"`);
    expect(svg.split(`<title>${escaped}</title>`)).toHaveLength(3);
    expect(svg).not.toContain('<script>');
    expect(() => renderSvg([{ ...copper, color: 'url(example.svg)' }])).toThrow(/颜色/);
  });

  it('空层保持正尺寸，重名图层生成唯一 id', () => {
    const empty: SvgLayer = { id: 'zs-profile', polygons: [] };
    const svg = renderSvg([empty, empty], { marginMm: 0 });
    expect(svg).toContain('viewBox="0 0 1 1"');
    expect(svg).toContain('id="zs-profile-2"');
    expect(svg).toContain('id="zs-profile-3"');
    expect(() => renderSvg([], { marginMm: NaN })).toThrow(/留白/);
  });
});
