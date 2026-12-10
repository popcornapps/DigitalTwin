// Simple, generic Prev/Next pagination control shared by any table-style
// page that paginates an already-fetched in-memory list (no server-side
// page params involved - callers just slice their filtered array by `page`).

export interface PaginationProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  itemLabel: string;
  onPageChange: (page: number) => void;
}

export function Pagination({ page, totalPages, totalItems, pageSize, itemLabel, onPageChange }: PaginationProps) {
  if (totalPages <= 1) return null;
  const shown = Math.max(0, Math.min(pageSize, totalItems - (page - 1) * pageSize));
  return (
    <div className="flex items-center justify-between px-5 py-3 border-t border-gray-100 bg-gray-50/60 rounded-b-xl">
      <span className="text-xs font-medium text-gray-500">
        Showing {shown} of {totalItems} {itemLabel} — page {page} of {totalPages}
      </span>
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          className="px-4 py-1.5 rounded-full text-xs font-bold text-gray-500 border border-gray-200 bg-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50 transition-colors"
        >
          Previous
        </button>
        <button
          type="button"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
          className="px-4 py-1.5 rounded-full text-xs font-bold text-gray-800 border border-gray-300 bg-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-gray-50 transition-colors"
        >
          Next
        </button>
      </div>
    </div>
  );
}
