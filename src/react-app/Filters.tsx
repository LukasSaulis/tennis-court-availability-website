import { useId, useLayoutEffect, useEffect, useMemo, useRef, useState, type Ref } from "react";
import type { Mode } from "../availability";
import { dropdownSummary, filterBadge, type Selection } from "./filterSummary";
import "./Filters.css";

const MANUAL_REFRESH_COOLDOWN_MS = 60_000;
const REFRESH_OPTIONS = [
  { label: "15m", ms: 900000 },
  { label: "30m", ms: 1800000 },
  { label: "1h", ms: 3600000 },
];

export type Filter = Selection & {
  setSelectedValues: (values: string[]) => void;
  onSelectAll?: () => void;
  searchable?: boolean;
  showOnlyButton?: boolean;
};

const icons = {
  filters: <path d="M3 7h4m4 0h10M3 17h10m4 0h4M11 7a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 10a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z" />,
  pin: <><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.75" /></>,
  route: <><circle cx="6" cy="6" r="2.5" /><circle cx="18" cy="18" r="2.5" />
    <path d="M8.5 6H18a3 3 0 0 1 0 6H6a3 3 0 0 0 0 6h9.5" /></>,
  settings: <><path d="m9.5 4 1-2h3l1 2 2 .9 2.2-.7 2 2.2-.7 2.2.9 2 2 .9v2.8l-2 1-.9 1.9.7 2.2-2 2.1-2.2-.7-2 .9-1 2h-3l-1-2-2-.9-2.2.7-2-2.1.7-2.2-.9-2-2-1v-2.8l2-1 .9-1.9-.7-2.2 2-2.2 2.2.7Z" transform="translate(1.2 .45) scale(.9)" />
    <circle cx="12" cy="12" r="3.25" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
};

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg className={`filter-icon icon-${name}`} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icons[name]}
    </svg>
  );
}

function RefreshButton({ onRefresh }: { onRefresh: () => void }) {
  const [secondsLeft, setSecondsLeft] = useState(0);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  function handleClick() {
    // Lock synchronously, even before React renders the disabled button.
    if (timer.current !== undefined) return;
    const deadline = Date.now() + MANUAL_REFRESH_COOLDOWN_MS;

    function updateCountdown() {
      const remaining = Math.max(0, deadline - Date.now());
      setSecondsLeft(Math.ceil(remaining / 1000));
      timer.current = remaining > 0
        ? window.setTimeout(updateCountdown, Math.min(remaining, 1000))
        : undefined;
    }

    updateCountdown();
    onRefresh();
  }

  const disabled = secondsLeft > 0;
  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={disabled}
      className="refresh-button"
      aria-description={disabled ? `Available in ${secondsLeft} seconds` : undefined}
    >
      Refresh
    </button>
  );
}

// A fixed menu can extend past the animated panels and the scrollable table.
// Align it with its control, shifting at viewport edges or above the control.
function positionMenu(button: HTMLElement, menu: HTMLElement) {
  const rect = button.getBoundingClientRect();
  const viewport = window.visualViewport;
  const top = viewport?.offsetTop ?? 0;
  const left = viewport?.offsetLeft ?? 0;
  const width = viewport?.width ?? document.documentElement.clientWidth;
  const height = viewport?.height ?? window.innerHeight;
  const above = rect.top - top - 12;
  const below = top + height - rect.bottom - 12;
  const flip = below < 240 && above > below;

  menu.style.minWidth = `${Math.min(rect.width, width - 16)}px`;
  menu.style.maxWidth = `${width - 16}px`;
  menu.style.maxHeight = `${Math.min(flip ? above : below, height - 16)}px`;
  menu.style.left = `${Math.max(left + 8, Math.min(rect.left, left + width - menu.offsetWidth - 8))}px`;
  const y = flip ? rect.top - 4 - menu.offsetHeight : rect.bottom + 4;
  menu.style.top = `${Math.max(top + 8, Math.min(y, top + height - menu.offsetHeight - 8))}px`;
}

function MultiSelectDropdown(filter: Filter) {
  const {
    title, options, selectedValues, setSelectedValues, searchable, showOnlyButton,
    onSelectAll = () => setSelectedValues(options.map(option => option.value)),
  } = filter;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const button = buttonRef.current;
    const menu = menuRef.current;
    if (!open || !button || !menu) return;
    const position = () => positionMenu(button, menu);
    const closeOutside = (event: Event) => {
      if (!button.parentElement?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        button.focus();
      }
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(button);
    observer.observe(menu);
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      document.removeEventListener("pointerdown", closeOutside);
      document.removeEventListener("focusin", closeOutside);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("scroll", position, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
    };
  }, [open]);

  useEffect(() => {
    setSearch("");
  }, [options]);

  const filteredOptions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) => o.label.toLowerCase().includes(q));
  }, [options, search]);

  return (
    <div className="filter-field">
      <label htmlFor={id}>{title}</label>
      <button type="button" ref={buttonRef} id={id} className="filter-control"
        aria-expanded={open} aria-controls={open ? id + "-menu" : undefined}
        aria-describedby={id + "-value"} disabled={!options.length} onClick={() => setOpen(value => !value)}>
        <span id={id + "-value"}>{dropdownSummary(filter)}</span>
        <Icon name="chevron" />
      </button>
      {open && (
        <div ref={menuRef} id={id + "-menu"} role="group" aria-label={title}
          className={searchable ? "filter-menu venue-menu" : "filter-menu"}>
          <div className="menu-header">
            {searchable ? (
              <input type="search" value={search} onChange={event => setSearch(event.target.value)}
                aria-label="Search venues" placeholder="Search venues..." />
            ) : <strong>{title}</strong>}
            <button type="button" onClick={onSelectAll}>All</button>
          </div>
          <div className="menu-options">
            {filteredOptions.map(o => {
              const checked = selectedValues.includes(o.value);
              const lastChecked = checked && selectedValues.length === 1;
              return (
                <div key={o.value} className={checked ? "menu-option selected" : "menu-option"}>
                  <label title={lastChecked ? "Select another option before unchecking this one." : undefined}>
                    <input type="checkbox" checked={checked} disabled={lastChecked}
                      onChange={event => {
                        if (event.target.checked) {
                          setSelectedValues([...selectedValues, o.value]);
                        } else if (!lastChecked) {
                          setSelectedValues(selectedValues.filter(v => v !== o.value));
                        }
                      }}
                    />
                    {o.label}
                  </label>
                  {showOnlyButton && !lastChecked && (
                    <button type="button" aria-label={`Select only ${o.label}`} onClick={() => setSelectedValues([o.value])}>
                      Only
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

type Props = {
  courtFilters: Filter[];
  travelFilters: Filter[];
  mode: Mode;
  setMode: (mode: Mode) => void;
  test: boolean;
  changeTest: (enabled: boolean) => void;
  refreshMs: number;
  setRefreshMs: (ms: number) => void;
  refreshSelectRef: Ref<HTMLSelectElement>;
  updated: string;
  onRefresh: () => void;
};

function RefreshInterval({ refreshMs, setRefreshMs, refreshSelectRef }: Pick<Props, "refreshMs" | "setRefreshMs"> & {
  refreshSelectRef?: Ref<HTMLSelectElement>;
}) {
  return (
    <select className="filter-control" aria-label="Auto-refresh" ref={refreshSelectRef}
      value={refreshMs} onChange={event => setRefreshMs(Number(event.target.value))}>
      {REFRESH_OPTIONS.map(o => <option key={o.ms} value={o.ms}>{o.label}</option>)}
    </select>
  );
}

export function Filters({
  courtFilters, travelFilters, mode, setMode, test, changeTest,
  refreshMs, setRefreshMs, refreshSelectRef, updated, onRefresh,
}: Props) {
  const [expanded, setExpanded] = useState(true);
  const badges = [...courtFilters, ...travelFilters].map(filterBadge).filter(Boolean);

  return (
    <section className="filters" aria-label="Filters & settings">
      <h2>
        <button type="button" className="filters-toggle" aria-expanded={expanded} aria-controls="filter-panels"
          onClick={() => setExpanded(value => !value)}>
          <Icon name="filters" />
          Filters &amp; settings
          <Icon name="chevron" />
        </button>
      </h2>
      {badges.length > 0 && (
        <div className="filter-fold" inert={expanded}>
          <div className="fold-content">
            <ul className="filter-badges" aria-label="Active filters">
              {badges.map(badge => <li key={badge}>{badge}</li>)}
            </ul>
          </div>
        </div>
      )}
      <div className="filter-fold" id="filter-panels" inert={!expanded}>
        <div className="fold-content">
          <div className="filter-panels">
            <section className="court-preferences">
              <h3><Icon name="pin" />Court Preferences</h3>
              <div className="court-fields">
                {courtFilters.map(filter => <MultiSelectDropdown key={filter.title} {...filter} />)}
              </div>
            </section>
            <section className="travel-preferences">
              <h3><Icon name="route" />Travel Preferences</h3>
              {travelFilters.map(filter => <MultiSelectDropdown key={filter.title} {...filter} />)}
            </section>
            <section className="system-settings">
              <h3><Icon name="settings" />System Settings</h3>
              <label className="filter-field">
                Mode
                <select className="filter-control" value={mode} onChange={event => setMode(event.target.value as Mode)}
                  aria-description="Working limits weekday starts to 6pm or later. Vacation includes all times on the next refresh.">
                  <option value="working">Working</option>
                  <option value="vacation">Vacation</option>
                </select>
              </label>
              <label className="filter-field">
                Test
                <select className="filter-control" value={test ? "yes" : "no"}
                  onChange={event => changeTest(event.target.value === "yes")}
                  aria-description="Test scans only Barley Lane Rec Ground two days from today, with starts from 10am through 8pm.">
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              </label>
              <label className="filter-field">
                Auto-refresh
                <RefreshInterval refreshMs={refreshMs} setRefreshMs={setRefreshMs} />
              </label>
            </section>
          </div>
        </div>
      </div>
      <div className="refresh-toolbar">
        <div className="last-refresh">Last refresh: <span>{updated}</span></div>
        <RefreshInterval refreshMs={refreshMs} setRefreshMs={setRefreshMs} refreshSelectRef={refreshSelectRef} />
        <RefreshButton onRefresh={onRefresh} />
      </div>
    </section>
  );
}
