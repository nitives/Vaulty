import {
  sfHouse,
  sfNewspaper,
  sfCircleDashed,
} from "@bradleyhodges/sfsymbols";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import sidebarStyles from "@/styles/modules/Sidebar.module.css";

interface ViewSelectorProps {
  activeFilter: string;
  onFilterChange: (filter: string) => void;
  unseenPulseCount?: number;
}

const views = [
  { id: "home", label: "Home", icon: sfHouse, filter: "all" },
  { id: "feeds", label: "Feeds", icon: sfNewspaper, filter: "feeds" },
  { id: "coming-soon1", label: "Coming Soon", icon: sfCircleDashed },
  { id: "coming-soon2", label: "Coming Soon", icon: sfCircleDashed },
];

export const ViewSelector = ({
  activeFilter,
  onFilterChange,
  unseenPulseCount = 0,
}: ViewSelectorProps) => {
  const activeView = activeFilter === "feeds" ? "feeds" : "home";

  return (
    <div className={sidebarStyles.viewSelector} role="group" aria-label="Views">
      {views.map((view) => {
        const isActive = view.id === activeView;
        const hasUnread = view.id === "feeds" && unseenPulseCount > 0;

        return (
          <button
            key={view.id}
            type="button"
            className={sidebarStyles.viewSelectorItem}
            aria-label={
              hasUnread
                ? `${view.label}, ${unseenPulseCount} unread`
                : view.label
            }
            aria-pressed={isActive}
            title={view.label}
            onClick={
              view.filter ? () => onFilterChange(view.filter) : undefined
            }
          >
            <SFIcon icon={view.icon} size={14} />
            {isActive && (
              <span className={sidebarStyles.viewSelectorLabel}>
                {view.label}
              </span>
            )}
            {hasUnread && (
              <span
                className={sidebarStyles.viewSelectorBadge}
                aria-hidden="true"
              >
                {unseenPulseCount > 99 ? "99+" : unseenPulseCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};
