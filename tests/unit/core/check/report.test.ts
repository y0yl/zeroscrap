import { describe, expect, it } from 'vitest';

import { loadPackage, renderHtmlReport, runChecks } from '@zeroscrap/core';

import { filesOf, referenceOf, sample } from './board.ts';

describe('HTML 报告', () => {
  const made = sample();
  made.tracks.push({ net: null, layer: 1, x1: 9, y1: 10, x2: 9, y2: 14, w: 0.3 });
  const pack = loadPackage(filesOf(made));
  const outcome = runChecks({ package: pack, reference: referenceOf(sample()) });
  const html = renderHtmlReport({
    title: '<b>板子</b>',
    meta: [['工程', 'a & b']],
    outcome,
    package: pack,
  });

  it('结论、问题表、桥接区域和各铜层都在一个文件里，不引用外部资源', () => {
    expect(html).toContain('发现 1 个错误');
    expect(html).toContain('data-id="N2-001"');
    expect(html).toContain('class="region error"');
    expect(html).toContain('data-layer="TOP"');
    expect(html).toContain('data-layer="BOTTOM"');
    expect(html.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|src=/);
  });

  it('未执行的检查写明“未执行”，也计入结论', () => {
    const skipped = outcome.checks.filter((c) => c.status === 'not_run').length;
    expect(html).toContain(`另有 ${skipped} 项检查未执行`);
    expect(html.match(/class="n not_run">未执行/g)).toHaveLength(skipped);
  });

  it('来自工程的文字都转义', () => {
    expect(html).not.toContain('<b>板子</b>');
    expect(html).toContain('&lt;b&gt;板子&lt;/b&gt;');
    expect(html).toContain('a &amp; b');
  });

  it('标记落在图上对应的位置', () => {
    const pin = /class="pin error" data-id="N2-001"[^>]*style="left:([\d.]+)%;top:([\d.]+)%"/.exec(
      html,
    )!;
    // 30 mm 见方的板，四周各留 0.5 mm。
    expect(Number(pin[1])).toBeCloseTo(((9 + 0.5) / 31) * 100, 0);
    expect(Number(pin[2])).toBeCloseTo(((30 - 12 + 0.5) / 31) * 100, 0);
  });
});
