"use client";

import { useState, useRef, useEffect, type CSSProperties } from "react";
import clsx from "clsx";
import SFIcon from "@bradleyhodges/sfsymbols-react";
import {
  sfPlayFill,
  sfPauseFill,
  sfXmark,
  sfMusicNote,
} from "@bradleyhodges/sfsymbols";
import { useColor } from "color-thief-react";
import type { Item } from "./ItemCard";
import { useSettings } from "@/lib/settings";
import audioStyles from "@/styles/modules/AudioWidget.module.css";
import { useResolvedMediaUrl } from "@/hooks/useResolvedMediaUrl";

function getFileNameFallback(
  pathOrUrl: string | null | undefined,
): string | null {
  if (!pathOrUrl) return null;

  const normalized = pathOrUrl.replace(/\\/g, "/");
  const filename = normalized.split("/").pop();
  if (!filename) return null;

  let decoded = filename;
  try {
    decoded = decodeURIComponent(filename);
  } catch {
    // Keep filenames containing a literal percent sign readable.
  }
  const withoutTimestamp = decoded.replace(/^\d+_/, "");
  const withoutExt = withoutTimestamp.replace(/\.[^/.]+$/, "");
  return withoutExt.trim() || null;
}

export interface AudioWidgetProps {
  item: Item;
  audioUrl: string;
}

function formatAudioTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

function getCoverColorStyle(
  color: string | undefined,
): CSSProperties | undefined {
  if (!color || !/^#[a-f\d]{6}$/i.test(color)) return undefined;
  const channels = [1, 3, 5].map(
    (offset) => parseInt(color.slice(offset, offset + 2), 16) / 255,
  );
  const [r, g, b] = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const foreground = luminance > 0.179 ? "0 0 0" : "255 255 255";
  return {
    "--audio-background-color": color,
    "--audio-foreground-color": `rgb(${foreground})`,
    "--audio-secondary-color": `rgb(${foreground} / 65%)`,
    "--audio-time-color": `rgb(${foreground} / 75%)`,
    "--audio-track-color": `rgb(${foreground} / 15%)`,
    "--audio-fill-color": `rgb(${foreground})`,
  } as CSSProperties;
}

export function AudioWidget({ item, audioUrl }: AudioWidgetProps) {
  const { settings } = useSettings();
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [hoverExpanded, setHoverExpanded] = useState(false);
  const [isSeekFocused, setIsSeekFocused] = useState(false);
  const [isSeeking, setIsSeeking] = useState(false);
  const [playError, setPlayError] = useState<string | null>(null);
  const [failedCoverUrl, setFailedCoverUrl] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoveringRef = useRef(false);
  const seekingRef = useRef(false);
  const resolvedAudioUrl = useResolvedMediaUrl(audioUrl);

  const meta = item.metadata ?? {};
  const title =
    meta.title?.trim() ||
    item.content.trim() ||
    getFileNameFallback(audioUrl) ||
    "Unknown Track";
  const artist = meta.artist?.trim() || "Unknown Artist";
  const subtitle = [artist, meta.album?.trim()].filter(Boolean).join(" — ");
  const coverUrl = useResolvedMediaUrl(meta.image || null);
  const showCover = Boolean(coverUrl) && failedCoverUrl !== coverUrl;
  const {
    data: extractedColor,
    loading: colorLoading,
    error: colorError,
  } = useColor(showCover ? coverUrl : "", "hex", { crossOrigin: "anonymous" });
  const coverColorStyle =
    showCover && !colorLoading && !colorError
      ? getCoverColorStyle(extractedColor)
      : undefined;
  const canSeek = Number.isFinite(duration) && duration > 0;
  const progress = canSeek
    ? Math.min(100, Math.max(0, (currentTime / duration) * 100))
    : 0;
  const isExpanded = hoverExpanded || isSeekFocused || isSeeking;

  const clearHoverTimer = () => {
    if (hoverTimerRef.current !== null) {
      clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) clearTimeout(hoverTimerRef.current);
    };
  }, []);

  const startSeekHover = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    hoveringRef.current = true;
    clearHoverTimer();
    hoverTimerRef.current = setTimeout(() => {
      hoverTimerRef.current = null;
      if (hoveringRef.current) setHoverExpanded(true);
    }, 200);
  };

  const endSeekHover = () => {
    hoveringRef.current = false;
    clearHoverTimer();
    setHoverExpanded(false);
  };

  const endSeek = () => {
    seekingRef.current = false;
    setIsSeeking(false);
    setIsSeekFocused(false);
    if (!hoveringRef.current) setHoverExpanded(false);
  };

  const resetPlayback = () => {
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setPlayError(null);
    clearHoverTimer();
    setHoverExpanded(false);
    endSeek();
  };

  const syncAudioTiming = (audio: HTMLAudioElement) => {
    const nextDuration =
      Number.isFinite(audio.duration) && audio.duration > 0
        ? audio.duration
        : 0;
    setDuration(nextDuration);
    if (!seekingRef.current) {
      setCurrentTime(
        Number.isFinite(audio.currentTime)
          ? Math.min(nextDuration, Math.max(0, audio.currentTime))
          : 0,
      );
    }
  };

  const togglePlay = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const audio = audioRef.current;
    if (!audio || !resolvedAudioUrl) return;
    setPlayError(null);
    if (!audio.paused && !audio.ended) {
      audio.pause();
      return;
    }
    try {
      if (audio.ended) audio.currentTime = 0;
      await audio.play();
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") return;
      if (audioRef.current === audio) {
        setIsPlaying(false);
        setPlayError("This audio could not be played. Try again.");
      }
    }
  };

  const handleSeek = (event: React.ChangeEvent<HTMLInputElement>) => {
    event.stopPropagation();
    const audio = audioRef.current;
    const nextTime = Number(event.target.value);
    if (!audio || !canSeek || !Number.isFinite(nextTime)) return;
    const clamped = Math.min(duration, Math.max(0, nextTime));
    audio.currentTime = clamped;
    setCurrentTime(clamped);
  };

  return (
    <div
      className={audioStyles.card}
      style={coverColorStyle}
      data-expanded={isExpanded}
      data-reduce-motion={settings.reduceMotion ?? false}
      role="group"
      aria-label={`Audio: ${title}`}
    >
      <audio
        ref={audioRef}
        src={resolvedAudioUrl}
        preload="metadata"
        hidden
        onLoadedMetadata={(event) => syncAudioTiming(event.currentTarget)}
        onDurationChange={(event) => syncAudioTiming(event.currentTarget)}
        onTimeUpdate={(event) => syncAudioTiming(event.currentTarget)}
        onPlay={() => {
          setIsPlaying(true);
          setPlayError(null);
        }}
        onPause={() => setIsPlaying(false)}
        onEnded={() => {
          setIsPlaying(false);
          setCurrentTime(0);
        }}
        onLoadStart={resetPlayback}
        onEmptied={resetPlayback}
        onError={() => {
          resetPlayback();
          setPlayError("This audio could not be loaded.");
        }}
      />
      <div className={audioStyles.frame}>
        <div className={audioStyles.cover}>
          {showCover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={coverUrl}
              alt={title}
              className={audioStyles.coverImage}
              onError={() => setFailedCoverUrl(coverUrl)}
            />
          ) : (
            <div className={audioStyles.coverFallback} aria-hidden="true">
              <SFIcon icon={sfMusicNote} size={16} />
            </div>
          )}
        </div>
        <div className={audioStyles.details}>
          <div className={audioStyles.title} title={title}>
            {title}
          </div>
          <div
            className={clsx(
              audioStyles.subtitle,
              playError && audioStyles.error,
            )}
            title={playError || subtitle}
            role={playError ? "status" : undefined}
          >
            {playError || subtitle}
          </div>
        </div>
        <button
          type="button"
          onClick={togglePlay}
          className={audioStyles.playButton}
          aria-label={isPlaying ? "Pause audio" : "Play audio"}
          disabled={!resolvedAudioUrl}
        >
          <SFIcon icon={isPlaying ? sfPauseFill : sfPlayFill} size={16} />
        </button>
      </div>
      <div
        className={audioStyles.controls}
        onPointerEnter={startSeekHover}
        onPointerLeave={endSeekHover}
      >
        <input
          type="range"
          className={audioStyles.seekInput}
          min={0}
          max={canSeek ? duration : 0}
          step={0.1}
          value={canSeek ? Math.min(duration, Math.max(0, currentTime)) : 0}
          disabled={!canSeek}
          aria-label="Seek audio"
          aria-valuetext={`${formatAudioTime(currentTime)} of ${formatAudioTime(duration)}`}
          style={{ "--audio-progress": `${progress}%` } as CSSProperties}
          onChange={handleSeek}
          onClick={(event) => event.stopPropagation()}
          onFocus={() => setIsSeekFocused(!seekingRef.current)}
          onBlur={() => setIsSeekFocused(false)}
          onKeyDown={() => setIsSeekFocused(true)}
          onPointerDown={(event) => {
            if (!canSeek) return;
            event.stopPropagation();
            clearHoverTimer();
            seekingRef.current = true;
            setIsSeeking(true);
            setIsSeekFocused(false);
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerUp={endSeek}
          onPointerCancel={endSeek}
          onLostPointerCapture={endSeek}
        />
      </div>
      <div className={audioStyles.timeLabels} aria-hidden="true">
        <span className={audioStyles.timeLabel}>
          {formatAudioTime(currentTime)}
        </span>
        <span className={audioStyles.timeLabel}>
          –{formatAudioTime(duration - currentTime)}
        </span>
      </div>
    </div>
  );
}

export interface AudioPreviewProps {
  metadata: {
    title?: string;
    artist?: string;
    image?: string;
  };
  filename: string;
  onRemove?: () => void;
}

export function AudioPreview({
  metadata,
  filename,
  onRemove,
}: AudioPreviewProps) {
  const title = metadata.title || filename;
  const artist = metadata.artist || "Unknown Artist";

  const coverUrl = useResolvedMediaUrl(metadata.image || null);
  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");

  const { data: extractedColor } = useColor(coverUrl || "", "hex", {
    crossOrigin: "anonymous",
  });

  const hexToRgb = (hex: string) => {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result
      ? {
          r: parseInt(result[1], 16),
          g: parseInt(result[2], 16),
          b: parseInt(result[3], 16),
        }
      : null;
  };

  let bgColor = "#262626";
  if (extractedColor) {
    const rgb = hexToRgb(extractedColor);
    if (rgb) {
      bgColor = `rgb(${Math.floor(rgb.r * 0.4)}, ${Math.floor(rgb.g * 0.4)}, ${Math.floor(rgb.b * 0.4)})`;
    }
  }

  return (
    <div className="relative group/audio">
      <div
        className="flex items-center p-3 rounded-3xl gap-3 transition-colors duration-500 ease-in-out w-64"
        style={{
          backgroundColor: bgColor,
        }}
      >
        <div className="relative shrink-0 size-12 rounded-[10px] overflow-hidden shadow-sm select-none">
          {coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={coverUrl}
              alt={title}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className={audioStyles.coverFallback}>♪</div>
          )}
        </div>
        <div
          className="min-w-0 flex-1 flex flex-col justify-center"
          style={{ mixBlendMode: isDark ? "plus-lighter" : "color-dodge" }}
        >
          <div
            className={clsx(
              "truncate font-bold",
              isDark ? "text-neutral-200" : "text-neutral-500",
            )}
            style={{ fontSize: "16px" }}
          >
            {title}
          </div>
          <div
            className={clsx(
              "truncate font-medium",
              isDark ? "text-neutral-400" : "text-neutral-500",
            )}
            style={{ fontSize: "12px" }}
          >
            {artist}
          </div>
        </div>
      </div>
      {onRemove && (
        <button
          onClick={onRemove}
          className={clsx(
            "cursor-pointer",
            "absolute -top-2 -right-2 transition-all",
            "opacity-0 group-hover/audio:opacity-100",
            "flex items-center justify-center",
            "rounded-full p-1 size-6",
            isDark
              ? "bg-neutral-600 hover:bg-neutral-500 text-neutral-300 hover:text-neutral-100"
              : "bg-neutral-300 hover:bg-neutral-400 text-neutral-500 hover:text-neutral-700",
            "backdrop-blur-md",
            "shadow-sm",
          )}
          aria-label="Remove audio"
        >
          <SFIcon icon={sfXmark} size={10} weight={3} />
        </button>
      )}
    </div>
  );
}
