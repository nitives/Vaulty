import { useDroppable } from "@dnd-kit/core";
import clsx from "clsx";

export function SidebarDropZone({
  parentId,
  beforeId,
}: {
  parentId: string | null;
  beforeId: string | null;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `sidebar-insert:${JSON.stringify([parentId, beforeId])}`,
    data: { type: "sidebar-insert", parentId, beforeId },
  });
  return (
    <div
      className="relative h-0 !my-0"
      aria-hidden="true"
    >
      <div
        ref={setNodeRef}
        data-sidebar-insert-before={beforeId ?? "end"}
        className="pointer-events-none absolute inset-x-0 -top-1 h-2"
      >
        <div
          className={clsx(
            "absolute inset-x-1 top-1 h-0.5 rounded-full bg-[var(--accent-500)]",
            !isOver && "opacity-0",
          )}
        />
      </div>
    </div>
  );
}
