import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { t } from "@/text/catalogue";

/*
 * A read-only table of API rows (internal-ui code-generation Step 17; performance-design: at most
 * 200 rows a page, "Show more" for the next). Every column has a header; the first cell of a row is
 * its row header. Rows are keyed by the record's ID, never by position.
 */
export interface Column<R> {
  readonly header: string;
  readonly cell: (row: R) => ReactNode;
}

export function DataTable<R>({
  caption,
  columns,
  rows,
  rowKey,
  onMore,
  loadingMore = false,
}: {
  readonly caption: string;
  readonly columns: readonly Column<R>[];
  readonly rows: readonly R[];
  readonly rowKey: (row: R) => string;
  readonly onMore?: () => void;
  readonly loadingMore?: boolean;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="data-table">
      <Table>
        <TableCaption>{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHead key={c.header}>{c.header}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow>
              <TableCell colSpan={columns.length}>{t("internal.table.empty")}</TableCell>
            </TableRow>
          ) : (
            rows.map((row) => (
              <TableRow key={rowKey(row)}>
                {columns.map((c, i) =>
                  i === 0 ? (
                    <TableHead key={c.header} scope="row" className="font-normal">
                      {c.cell(row)}
                    </TableHead>
                  ) : (
                    <TableCell key={c.header}>{c.cell(row)}</TableCell>
                  ),
                )}
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>
      {onMore ? (
        <div>
          <Button variant="secondary" onClick={onMore} disabled={loadingMore}>
            {loadingMore ? t("common.loading") : t("internal.table.more")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
