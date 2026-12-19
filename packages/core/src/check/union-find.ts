/** 按秩合并加路径减半。 */
export class UnionFind {
  private readonly parent: number[] = [];
  private readonly rank: number[] = [];

  constructor(size = 0) {
    for (let i = 0; i < size; i++) this.add();
  }

  add(): number {
    this.rank.push(0);
    return this.parent.push(this.parent.length) - 1;
  }

  find(i: number): number {
    let node = i;
    while (this.parent[node] !== node) {
      const up = this.parent[this.parent[node]!]!;
      this.parent[node] = up;
      node = up;
    }
    return node;
  }

  /** 返回 false 表示两者本来就在同一集合。 */
  join(a: number, b: number): boolean {
    let x = this.find(a),
      y = this.find(b);
    if (x === y) return false;
    if (this.rank[x]! < this.rank[y]!) [x, y] = [y, x];
    this.parent[y] = x;
    if (this.rank[x] === this.rank[y]) this.rank[x]!++;
    return true;
  }
}
