import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";

// One distribution per run, tree size and edit cardinality. Avoid aggregating
// cold and warm model runs, fixture responses or different background loads.
const paths = process.argv.slice(2);
assert.ok(paths.length, "Pass one or more reports produced by quick-edit-scale.test.ts");
function quantile(rows, key, percentile = .5) {
  const sorted = rows.map(row => row[key]).sort((a, b) => a - b);
  return Math.round(sorted[Math.ceil(percentile * sorted.length) - 1]);
}

console.log("# Длительность по сериям");
console.log();
console.log("Все времена в миллисекундах. Для этапов указаны медианы. [Методика и ограничения](README.md)");
console.log();
console.log("| Серия | Узлы | Входы | Верно | ≤10 с | p50 | p95 | Макс. | До модели | Модель | После модели | Чтение | Запись | Вызовы |");
console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const path of paths) {
  const { cycles, results, singlesOnly } = JSON.parse(readFileSync(path, "utf8"));
  for (const size of [100, 500]) {
    for (const count of singlesOnly ? [1] : [1, 2, 3]) {
      const rows = results.filter(row => row.stage === "edit" && row.size === size && row.count === count);
      assert.equal(rows.length, cycles, "Incomplete series in " + path);
      assert.equal(new Set(rows.map(row => row.cycle)).size, cycles, "Duplicate observations in " + path);
      const cells = [
        basename(path, ".json"), size, count, rows.length, rows.filter(row => row.elapsed <= 10_000).length,
        quantile(rows, "elapsed"), quantile(rows, "elapsed", .95), quantile(rows, "elapsed", 1),
        ...["untilModel", "model", "postModel", "readMs", "writeMs"].map(key => quantile(rows, key)),
        rows.reduce((sum, row) => sum + row.calls, 0)
      ];
      console.log("| " + cells.join(" | ") + " |");
    }
  }
}
