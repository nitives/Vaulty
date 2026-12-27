"use client";

import { useState } from "react";
import { useColor } from "color-thief-react";
import { useResolvedMediaUrl } from "@/hooks/useResolvedMediaUrl";
import { getLinkSiteName, safeExternalHref } from "@/lib/urls";
import type { Item } from "./ItemCard";
import linkWidgetStyles from "@/styles/modules/LinkWidget.module.css";
import clsx from "clsx";
import { ProgressiveBlur } from "../ui/ProgressiveBlur";

interface LinkWidgetProps {
  item: Item;
  fullWidth?: boolean;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
  if (!result) {
    return null;
  }
  return {
    r: parseInt(result[1], 16),
    g: parseInt(result[2], 16),
    b: parseInt(result[3], 16),
  };
}

function getBackgroundColor(isDark: boolean, color?: string): string {
  if (!color) {
    return isDark ? "rgba(255, 255, 255, 0.05)" : "rgba(0, 0, 0, 0.05)";
  }

  const rgb = hexToRgb(color);
  if (!rgb) {
    return isDark ? "rgba(255, 255, 255, 0.05)" : "rgba(0, 0, 0, 0.05)";
  }

  const isDarkMultiplier = 0.8;

  if (isDark) {
    return `rgb(${Math.floor(rgb.r * isDarkMultiplier)}, ${Math.floor(rgb.g * isDarkMultiplier)}, ${Math.floor(rgb.b * isDarkMultiplier)})`;
  }

  const lightMultiplier = 0.3;

  return `rgb(${Math.floor(rgb.r * lightMultiplier + 255 * (1 - lightMultiplier))}, ${Math.floor(rgb.g * lightMultiplier + 255 * (1 - lightMultiplier))}, ${Math.floor(rgb.b * lightMultiplier + 255 * (1 - lightMultiplier))}`;
}

export const LinkWidget = ({ item, fullWidth = false }: LinkWidgetProps) => {
  const [failedImagePath, setFailedImagePath] = useState<string | null>(null);
  const rawImagePath = item.metadata?.image?.trim() || "";
  const imageUrl = useResolvedMediaUrl(rawImagePath);
  const showImage = Boolean(imageUrl) && failedImagePath !== rawImagePath;

  const { data: extractedColor } = useColor(showImage ? imageUrl : "", "hex", {
    crossOrigin: "anonymous",
  });

  const isDark =
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark");

  const title = item.metadata?.title?.trim() || item.content;
  const rawDescription =
    item.metadata?.description?.trim() || "No description available.";
  const href = safeExternalHref(item.content);
  const hostname = href ? new URL(href).hostname : "";
  const isTwitterLink = ["x.com", "twitter.com"].some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
  );
  const description = isTwitterLink
    ? rawDescription.replace(
        /(\(@[A-Za-z0-9_]+\))\s+on\s+(?:X|Twitter)$/i,
        "$1",
      )
    : rawDescription;
  const hideTitle =
    isTwitterLink && (title === rawDescription || title === description);
  const cardContent = (
    <>
      {showImage && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          className="max-h-72 w-full object-cover"
          alt={title}
          onError={() => setFailedImagePath(rawImagePath)}
        />
      )}
      <div
        style={{ backgroundColor: getBackgroundColor(isDark, extractedColor) }}
        className="p-2 transition-colors duration-300"
      >
        <h2
          style={{
            color: isDark ? "rgba(255, 255, 255, 1)" : "rgba(0, 0, 0, 0.9)",
          }}
          className="text-lg font-bold tracking-tight"
        >
          {title}
        </h2>
        <p
          style={{
            color: isDark ? "rgba(100, 100, 100, 1)" : "rgba(130, 130, 130, 1)",
            mixBlendMode: isDark ? "plus-lighter" : "multiply",
          }}
          className="text-sm mix-blend-plus-lighter"
        >
          {description}
        </p>
      </div>
    </>
  );

  if (!href) {
    return (
      <div className="flex flex-col rounded-[12px] overflow-hidden max-w-[250px]">
        {cardContent}
      </div>
    );
  }

  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={clsx(linkWidgetStyles.card)}
      style={fullWidth ? { width: "100%" } : undefined}
    >
      {showImage && (
        <div className={linkWidgetStyles.imageContainer}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl}
            className={clsx(linkWidgetStyles.mainImage)}
            alt={title}
            onError={() => setFailedImagePath(rawImagePath)}
          />
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={imageUrl}
            className={clsx(linkWidgetStyles.flippedImage)}
            alt={title}
            onError={() => setFailedImagePath(rawImagePath)}
          />
          <div className={clsx(linkWidgetStyles.blurOverlay)}>
            <ProgressiveBlur
              height={100}
              steps={10}
              direction="to top"
              className="absolute bottom-0 left-0 w-full z-5"
            />
          </div>
        </div>
      )}
      <div className={clsx(linkWidgetStyles.content)}>
        <h3>{getLinkSiteName(href, item.metadata?.siteName)}</h3>
        {!hideTitle && <h2>{title}</h2>}
        <p>{description}</p>
        <span className={clsx(linkWidgetStyles.linkIcon)} aria-hidden="true">
          ↗
        </span>
      </div>
    </a>
  );
};
