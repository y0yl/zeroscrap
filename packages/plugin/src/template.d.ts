import type { ProductionExport } from '@zeroscrap/eda/production';

export function exportProduction(cli: {
  args: { board?: string; pcbUuid?: string; strictFocus: boolean; only: string[] };
}): Promise<ProductionExport>;
