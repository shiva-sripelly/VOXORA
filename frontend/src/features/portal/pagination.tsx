import { useState } from "react";
import { Button } from "@/components/ui/fields";

export function usePages<T>(rows: readonly T[], limit = 15, initialPage = 1) {
  const [requested, setPage] = useState(initialPage);
  const last = Math.max(1, Math.ceil(rows.length / limit));
  const page = Math.min(requested, last);
  return {
    page,
    last,
    setPage,
    visible: rows.slice((page - 1) * limit, page * limit),
  };
}

export function Pagination({
  page,
  last,
  setPage,
  total,
}: {
  page: number;
  last: number;
  total: number;
  setPage: (page: number) => void;
}) {
  return (
    <div className="portal-pagination">
      <span role="status">
        {total} {total === 1 ? "record" : "records"} · Page {page} of {last}
      </span>
      <nav aria-label="Table pagination" className="portal-inline">
        <Button
          variant="secondary"
          disabled={page <= 1}
          onClick={() => setPage(page - 1)}
        >
          Previous
        </Button>
        <Button
          variant="secondary"
          disabled={page >= last}
          onClick={() => setPage(page + 1)}
        >
          Next
        </Button>
      </nav>
    </div>
  );
}
