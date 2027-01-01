import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  ArrowUpDown,
  CheckCircle2,
  Download,
  Gauge,
  Layers,
  LayoutGrid,
  Link2,
  Pause,
  Play,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Table2,
  Turtle,
  Zap,
} from "lucide-react";

import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { AppSettings } from "@/types";
import type { ToastContent } from "@/components/ui/toast";
import { Button } from "@/components/ui/button";
import { ClearFiltersButton } from "@/components/ui/clear-filters-button";
import { Select } from "@/components/ui/select";
import { Tooltip } from "@/components/ui/tooltip";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { SelectionToggleButton } from "@/components/ui/selection-toggle";
import { GenreMultiSelect } from "@/components/ui/genre-multi-select";
import { YearDecadePicker } from "@/components/ui/year-decade-picker";
import type { SortOption, StateFilter } from "./downloadsFilters";

export interface DownloadsToolbarProps {
  appSettings: AppSettings | undefined;
  availableYears: number[];
  clearFilters: () => void;
  clearSelection: () => void;
  engineLabel: string;
  genreOptions: { name: string; count: number }[];
  hasActiveFilters: boolean;
  isQbt: boolean;
  onOpenSettings: () => void;
  onSearchChange?: (q: string) => void;
  openMagnetDialog: () => void;
  queryClient: QueryClient;
  refetchTorrents: () => Promise<unknown>;
  rematching: boolean;
  searchText: string;
  selectedGenres: string[];
  selectedYear: string;
  selectionMode: boolean;
  setActionError: Dispatch<SetStateAction<string | null>>;
  setRematching: Dispatch<SetStateAction<boolean>>;
  setSelectedGenres: Dispatch<SetStateAction<string[]>>;
  setSelectedYear: Dispatch<SetStateAction<string>>;
  setSelectionMode: Dispatch<SetStateAction<boolean>>;
  setSortBy: Dispatch<SetStateAction<SortOption>>;
  setStateFilter: Dispatch<SetStateAction<StateFilter>>;
  showToast: (input: ToastContent) => void;
  sortBy: SortOption;
  stateFilter: StateFilter;
  statusCounts: { all: number; downloading: number; paused: number; queued: number; completed: number };
  torrentsFetching: boolean;
  updateViewMode: (mode: "grid" | "table") => void;
  viewMode: "grid" | "table";
}

export default function DownloadsToolbar(props: DownloadsToolbarProps) {
  const {
    appSettings,
    availableYears,
    clearFilters,
    clearSelection,
    engineLabel,
    genreOptions,
    hasActiveFilters,
    isQbt,
    onOpenSettings,
    openMagnetDialog,
    queryClient,
    refetchTorrents,
    rematching,
    selectedGenres,
    selectedYear,
    selectionMode,
    setActionError,
    setRematching,
    setSelectedGenres,
    setSelectedYear,
    setSelectionMode,
    setSortBy,
    setStateFilter,
    showToast,
    sortBy,
    stateFilter,
    statusCounts,
    torrentsFetching,
    updateViewMode,
    viewMode,
  } = props;

  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!filtersOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filtersRef.current && !filtersRef.current.contains(e.target as Node)) {
        setFiltersOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [filtersOpen]);
  const collapsedCount = (selectedGenres.length > 0 ? 1 : 0) + (selectedYear !== "all" ? 1 : 0);

  return (
    <>
          <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex h-16 flex-nowrap items-center justify-between gap-2 border-b border-[hsl(var(--border))] bg-[hsl(var(--background))]/95 px-6 backdrop-blur-md">
            <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 [&>*]:shrink-0">
              <Select
                size="sm"
                value={stateFilter}
                onChange={(e) => setStateFilter(e.target.value as StateFilter)}
                className="w-36"
                icons={{
                  all: <Layers className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  downloading: <Download className="h-3.5 w-3.5 text-[var(--color-storage-downloading)]" />,
                  paused: <Pause className="h-3.5 w-3.5 text-[var(--color-status-planned)]" />,
                  queued: <Play className="h-3.5 w-3.5 text-zinc-400" />,
                  completed: <CheckCircle2 className="h-3.5 w-3.5 text-[var(--color-storage-on-disk)]" />,
                }}
              >
                <option value="all">All Status ({statusCounts.all})</option>
                <option value="downloading">Downloading ({statusCounts.downloading})</option>
                <option value="paused">Paused ({statusCounts.paused})</option>
                <option value="queued">Not Started ({statusCounts.queued})</option>
                <option value="completed">Completed ({statusCounts.completed})</option>
              </Select>

              <div className="hidden xl:flex items-center gap-1.5">
                <GenreMultiSelect
                  selected={selectedGenres}
                  onChange={setSelectedGenres}
                  options={genreOptions}
                  align="left"
                />

                <YearDecadePicker
                  value={selectedYear}
                  onChange={setSelectedYear}
                  availableYears={availableYears}
                  align="left"
                />
              </div>

              <div ref={filtersRef} className="relative inline-block xl:hidden">
                <Tooltip content="More filters" side="bottom">
                  <Button
                    type="button"
                    variant={collapsedCount > 0 ? "secondary" : "outline"}
                    size="sm"
                    onClick={() => setFiltersOpen((o) => !o)}
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Filters</span>
                    {collapsedCount > 0 && (
                      <span className="rounded-full bg-[hsl(var(--primary))]/20 px-1.5 font-mono text-[10px] font-semibold text-[hsl(var(--primary))] tabular-nums">
                        {collapsedCount}
                      </span>
                    )}
                  </Button>
                </Tooltip>
                {filtersOpen && (
                  <div className="absolute left-0 z-50 mt-1.5 w-72 rounded-xl border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-3 shadow-xl space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold uppercase tracking-wider text-[hsl(var(--muted-foreground))]">
                        Filters
                      </span>
                      {collapsedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedGenres([]);
                            setSelectedYear("all");
                          }}
                          className="text-[11px] font-medium text-[hsl(var(--primary))] hover:underline cursor-pointer"
                        >
                          Clear
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-[56px_1fr] items-center gap-2">
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">Genres</span>
                      <GenreMultiSelect
                        selected={selectedGenres}
                        onChange={setSelectedGenres}
                        options={genreOptions}
                        align="left"
                        className="w-full"
                      />
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">Year</span>
                      <YearDecadePicker
                        value={selectedYear}
                        onChange={setSelectedYear}
                        availableYears={availableYears}
                        align="left"
                        className="w-full"
                      />
                    </div>
                  </div>
                )}
              </div>

              <Select
                size="sm"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortOption)}
                className="w-36"
                icons={{
                  added_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  status: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  type: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  progress_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  size_desc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                  title_asc: <ArrowUpDown className="h-3.5 w-3.5 text-[hsl(var(--muted-foreground))]" />,
                }}
              >
                <option value="added_desc">Last Added</option>
                <option value="status">Sort: Status</option>
                <option value="type">Sort: Type</option>
                <option value="progress_desc">Sort: Progress</option>
                <option value="size_desc">Sort: Size</option>
                <option value="title_asc">Sort: Title (A–Z)</option>
              </Select>

              {hasActiveFilters && <ClearFiltersButton onClick={clearFilters} />}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              {!isQbt && appSettings && (
                <SegmentedTabs
                  iconOnly
                  size="sm"
                  ariaLabel="Download speed limit"
                  value={(appSettings.speed_profile || "high") as "low" | "medium" | "high"}
                  onChange={async (id) => {
                    const label =
                      id === "low" ? "Low" : id === "medium" ? "Med" : "High";
                    try {
                      const updated = await api.setSpeedProfile(id);
                      queryClient.setQueryData(["settings"], updated);
                      showToast(`Speed limit set to ${label}`);
                    } catch (err) {
                      setActionError(String(err));
                    }
                  }}
                  items={(
                    [
                      {
                        id: "low",
                        label: "Low",
                        Icon: Turtle,
                        dl: appSettings.speed_low_dl_kbps ?? 256,
                        ul: appSettings.speed_low_ul_kbps ?? 256,
                      },
                      {
                        id: "medium",
                        label: "Med",
                        Icon: Gauge,
                        dl: appSettings.speed_medium_dl_kbps ?? 2048,
                        ul: appSettings.speed_medium_ul_kbps ?? 2048,
                      },
                      {
                        id: "high",
                        label: "High",
                        Icon: Zap,
                        dl: 0,
                        ul: 0,
                      },
                    ] as const
                  ).map(({ id, label, Icon, dl, ul }) => ({
                    id,
                    label,
                    Icon,
                    title:
                      dl === 0 && ul === 0
                        ? `${label}: Unlimited speed`
                        : `${label}: ${dl === 0 ? "∞" : `${dl} KB/s`} down · ${ul === 0 ? "∞" : `${ul} KB/s`} up`,
                  }))}
                />
              )}
              <div className="inline-flex h-8 items-center rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--card))] p-0.5">
                {(
                  [
                    { id: "table", label: "Table View", Icon: Table2 },
                    { id: "grid", label: "Posters", Icon: LayoutGrid },
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <Tooltip key={id} content={label} side="bottom">
                    <button
                      type="button"
                      onClick={() => updateViewMode(id)}
                      className={cn(
                        "flex h-7 w-7 items-center justify-center rounded-md transition-colors duration-150 cursor-pointer",
                        viewMode === id
                          ? "bg-[hsl(var(--accent))] text-[hsl(var(--foreground))]"
                          : "text-[hsl(var(--muted-foreground))] hover:text-[hsl(var(--foreground))]",
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </button>
                  </Tooltip>
                ))}
              </div>
              <Tooltip content="Re-match unmatched downloads with TMDB and your library" side="bottom">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-8 p-0"
                  aria-label="Re-match unmatched downloads"
                  disabled={rematching}
                  onClick={async () => {
                    setRematching(true);
                    try {
                      const cleared = await api.qbtRematchUnmatched();
                      await queryClient.invalidateQueries({ queryKey: ["qbt-torrents"] });
                      showToast(
                        cleared > 0
                          ? `Re-matching ${cleared} unmatched download${cleared === 1 ? "" : "s"}...`
                          : "Refreshing download matches...",
                      );
                    } finally {
                      setRematching(false);
                    }
                  }}
                >
                  <Sparkles className={cn("h-3.5 w-3.5", rematching && "animate-pulse")} />
                </Button>
              </Tooltip>
              <SelectionToggleButton
                selectionMode={selectionMode}
                label="Select downloads"
                side="bottom"
                onToggle={() => {
                  if (selectionMode) clearSelection();
                  else setSelectionMode(true);
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={openMagnetDialog}
              >
                <Link2 className="h-3.5 w-3.5" />
                Add Magnet
              </Button>
              <Tooltip content={`Refresh torrents from ${engineLabel}`} side="bottom">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => refetchTorrents()}
                  aria-label="Refresh torrents"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", torrentsFetching && "animate-spin")} />
                </Button>
              </Tooltip>
              <Tooltip content="Download Settings" side="bottom">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onOpenSettings}
                  aria-label="Download Settings"
                >
                  <Settings className="h-4 w-4" />
                </Button>
              </Tooltip>
            </div>
          </div>
    </>
  );
}
