import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DbErDiagram } from "./DbErDiagram";
import type { DbTable } from "../../lib/db-viewer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const labels: Record<string, string> = {
        "db.noTables": "No tables",
        "db.pk": "PK",
        "db.tabEr": "ER Diagram",
      };
      return labels[key] ?? key;
    },
  }),
}));

function table(
  name: string,
  columnNames: string[],
  foreignKeys: DbTable["foreign_keys"] = [],
): DbTable {
  return {
    name,
    columns: columnNames.map((column) => ({
      name: column,
      column_type: "TEXT",
      not_null: false,
      pk: column === "id",
      default_value: null,
    })),
    primary_key: columnNames.includes("id") ? ["id"] : [],
    foreign_keys: foreignKeys,
    row_count: 0,
  };
}

function xCoordinates(d: string): number[] {
  const numbers = d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return numbers.filter((_, index) => index % 2 === 0);
}

function viewBoxWidth(svg: HTMLElement): number {
  return Number(svg.getAttribute("viewBox")!.split(" ")[2]);
}

describe("DbErDiagram", () => {
  it("renders an empty state with zero tables", () => {
    render(<DbErDiagram tables={[]} onSelectTable={vi.fn()} />);
    expect(screen.getByTestId("db-er-empty")).toHaveTextContent("No tables");
    expect(screen.queryByTestId("db-er-diagram")).not.toBeInTheDocument();
  });

  it("renders one box with its columns and a PK marker", () => {
    render(
      <DbErDiagram
        tables={[table("users", ["id", "name"])]}
        onSelectTable={vi.fn()}
      />,
    );
    const boxes = screen.getAllByTestId("er-table");
    expect(boxes).toHaveLength(1);
    expect(boxes[0]).toHaveTextContent("users");
    expect(boxes[0]).toHaveTextContent("PK id");
    expect(boxes[0]).toHaveTextContent("name");
    expect(screen.queryAllByTestId("er-edge")).toHaveLength(0);
  });

  it("renders one box per table and one edge per foreign key", () => {
    const tables = [
      table("users", ["id", "name"]),
      table(
        "posts",
        ["id", "user_id"],
        [{ from_column: "user_id", to_table: "users", to_column: "id" }],
      ),
      table(
        "comments",
        ["id", "post_id"],
        [{ from_column: "post_id", to_table: "posts", to_column: "id" }],
      ),
    ];
    render(<DbErDiagram tables={tables} onSelectTable={vi.fn()} />);
    expect(screen.getAllByTestId("er-table")).toHaveLength(3);
    expect(screen.getAllByTestId("er-edge")).toHaveLength(2);
  });

  it("scales the layout with many tables without NaN coordinates", () => {
    const tables = Array.from({ length: 12 }, (_, index) =>
      table(`t${index}`, ["id"]),
    );
    render(<DbErDiagram tables={tables} onSelectTable={vi.fn()} />);
    const svg = screen.getByTestId("db-er-diagram");
    expect(screen.getAllByTestId("er-table")).toHaveLength(12);
    expect(svg.getAttribute("viewBox")).toMatch(/^0 0 \d+ \d+$/);
    expect(svg.outerHTML).not.toContain("NaN");
  });

  it("calls onSelectTable when a box is clicked", () => {
    const onSelectTable = vi.fn();
    render(
      <DbErDiagram
        tables={[table("users", ["id"]), table("posts", ["id"])]}
        onSelectTable={onSelectTable}
      />,
    );
    fireEvent.click(screen.getAllByTestId("er-table")[1]);
    expect(onSelectTable).toHaveBeenCalledWith("posts");
  });

  it("ignores foreign keys pointing at tables that are not in the schema", () => {
    const tables = [
      table("posts", ["id", "user_id"], [
        { from_column: "user_id", to_table: "missing", to_column: "id" },
      ]),
    ];
    render(<DbErDiagram tables={tables} onSelectTable={vi.fn()} />);
    expect(screen.getAllByTestId("er-table")).toHaveLength(1);
    expect(screen.queryAllByTestId("er-edge")).toHaveLength(0);
  });

  it("routes a backward edge from the last card to the first inside the viewBox", () => {
    const tables = [
      table("users", ["id", "name"]),
      table("posts", ["id"]),
      table("tags", ["id"]),
      table("comments", ["id", "user_id"], [
        { from_column: "user_id", to_table: "users", to_column: "id" },
      ]),
    ];
    render(<DbErDiagram tables={tables} onSelectTable={vi.fn()} />);
    const edges = screen.getAllByTestId("er-edge");
    expect(edges).toHaveLength(1);
    const width = viewBoxWidth(screen.getByTestId("db-er-diagram"));
    const xs = xCoordinates(edges[0].getAttribute("d")!);
    expect(xs.length).toBeGreaterThan(0);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(width);
    }
  });

  it("routes a same-column reference as a curve inside the viewBox", () => {
    const tables = [
      table("users", ["id", "name"]),
      table("posts", ["id"]),
      table("comments", ["id", "user_id"], [
        { from_column: "user_id", to_table: "users", to_column: "id" },
      ]),
    ];
    render(<DbErDiagram tables={tables} onSelectTable={vi.fn()} />);
    const edges = screen.getAllByTestId("er-edge");
    expect(edges).toHaveLength(1);
    const width = viewBoxWidth(screen.getByTestId("db-er-diagram"));
    const xs = xCoordinates(edges[0].getAttribute("d")!);
    for (const x of xs) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(width);
    }
    expect(xs[1]).toBeGreaterThan(xs[0]);
  });
});
