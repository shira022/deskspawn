/**
 * DbErDiagram — dependency-free SVG entity-relationship view of a schema.
 *
 * Layout is deterministic: tables are placed on a sqrt-sized grid and each
 * box grows with its column count. Foreign keys are drawn as curved arrows
 * between the corresponding boxes. No positions can become NaN because the
 * table count is always at least 1 here and empty columns are padded.
 */

import { useTranslation } from "react-i18next";
import type { DbTable } from "../../lib/db-viewer";

export interface DbErDiagramProps {
  tables: DbTable[];
  onSelectTable: (name: string) => void;
}

const CARD_W = 184;
const GAP_X = 56;
const GAP_Y = 48;
const PAD = 16;
const HEADER_H = 26;
const ROW_H = 16;
const FOOTER_H = 8;
const CURVE = 28;

function cardHeight(table: DbTable): number {
  return HEADER_H + Math.max(table.columns.length, 1) * ROW_H + FOOTER_H;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function DbErDiagram({ tables, onSelectTable }: DbErDiagramProps) {
  const { t } = useTranslation();

  if (tables.length === 0) {
    return (
      <div
        data-testid="db-er-empty"
        className="flex h-full items-center justify-center p-4 text-sm text-muted-foreground"
      >
        {t("db.noTables")}
      </div>
    );
  }

  const cols = Math.max(1, Math.ceil(Math.sqrt(tables.length)));
  const rowCount = Math.ceil(tables.length / cols);
  const width = PAD * 2 + cols * CARD_W + (cols - 1) * GAP_X;
  const positions = new Map<string, { x: number; y: number; h: number }>();

  let y = PAD;
  for (let row = 0; row < rowCount; row++) {
    let rowHeight = 0;
    for (let col = 0; col < cols; col++) {
      const table = tables[row * cols + col];
      if (table) rowHeight = Math.max(rowHeight, cardHeight(table));
    }
    for (let col = 0; col < cols; col++) {
      const table = tables[row * cols + col];
      if (table) {
        positions.set(table.name, {
          x: PAD + col * (CARD_W + GAP_X),
          y,
          h: cardHeight(table),
        });
      }
    }
    y += rowHeight + GAP_Y;
  }
  const height = Math.max(PAD * 2, y - GAP_Y + PAD);

  const edges = tables.flatMap((table) =>
    table.foreign_keys.map((fk) => {
      const from = positions.get(table.name);
      const to = positions.get(fk.to_table);
      if (!from || !to) return null;

      let x1: number;
      let x2: number;
      let c1: number;
      let c2: number;

      if (to.x > from.x) {
        x1 = from.x + CARD_W;
        x2 = to.x;
        const bend = Math.max(CURVE, (x2 - x1) / 2);
        c1 = x1 + bend;
        c2 = x2 - bend;
      } else if (to.x < from.x) {
        x1 = from.x;
        x2 = to.x + CARD_W;
        const bend = Math.max(CURVE, (x1 - x2) / 2);
        c1 = x1 - bend;
        c2 = x2 + bend;
      } else {
        x1 = from.x + CARD_W;
        x2 = to.x + CARD_W;
        c1 = x1 + CURVE;
        c2 = x2 + CURVE;
      }

      const y1 = from.y + from.h / 2;
      const y2 = to.y + to.h / 2;
      const minX = PAD;
      const maxX = width - PAD;
      return {
        key: `${table.name}.${fk.from_column}->${fk.to_table}.${fk.to_column}`,
        d: `M ${x1} ${y1} C ${clamp(c1, minX, maxX)} ${y1}, ${clamp(c2, minX, maxX)} ${y2}, ${x2} ${y2}`,
      };
    }),
  ).filter((edge): edge is { key: string; d: string } => edge !== null);

  return (
    <svg
      data-testid="db-er-diagram"
      role="img"
      aria-label={t("db.tabEr")}
      viewBox={`0 0 ${width} ${height}`}
      width="100%"
      height="100%"
      className="h-full w-full"
    >
      <defs>
        <marker
          id="db-er-arrow"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b" />
        </marker>
      </defs>

      {edges.map((edge) => (
        <path
          key={edge.key}
          data-testid="er-edge"
          d={edge.d}
          fill="none"
          stroke="#64748b"
          strokeWidth={1.5}
          markerEnd="url(#db-er-arrow)"
        />
      ))}

      {tables.map((table) => {
        const pos = positions.get(table.name)!;
        return (
          <g
            key={table.name}
            data-testid="er-table"
            className="cursor-pointer"
            onClick={() => onSelectTable(table.name)}
          >
            <rect
              x={pos.x}
              y={pos.y}
              width={CARD_W}
              height={pos.h}
              rx={4}
              fill="#ffffff"
              stroke={table.primary_key.length > 0 ? "#2563eb" : "#94a3b8"}
              strokeWidth={1.5}
            />
            <text
              x={pos.x + 10}
              y={pos.y + HEADER_H - 8}
              fontSize={12}
              fontWeight={600}
              fill="#0f172a"
            >
              {table.name}
            </text>
            {table.columns.map((column, index) => (
              <text
                key={column.name}
                x={pos.x + 10}
                y={pos.y + HEADER_H + index * ROW_H + 10}
                fontSize={10}
                fill={column.pk ? "#2563eb" : "#475569"}
              >
                {column.pk ? `${t("db.pk")} ` : ""}
                {column.name}
                {column.column_type ? `: ${column.column_type}` : ""}
              </text>
            ))}
          </g>
        );
      })}
    </svg>
  );
}
