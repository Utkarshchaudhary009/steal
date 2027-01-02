"use client";

import { Check, Copy, ExternalLink, Globe, Pencil, X } from "lucide-react";
import { useEffect, useState } from "react";
import { getDomain } from "@/lib/items";

type PreviewPayload = {
  url: string;
  title: string | null;
  description: string | null;
  siteName: string | null;
  imageUrl: string | null;
  faviconUrl: string | null;
};

const CLIENT_CACHE_MAX_ENTRIES = 100;
const FETCH_DEBOUNCE_MS = 350;
const clientPreviewCache = new Map<string, PreviewPayload>();

function setClientPreviewCache(url: string, data: PreviewPayload) {
  if (clientPreviewCache.size >= CLIENT_CACHE_MAX_ENTRIES) {
    const oldest = clientPreviewCache.keys().next().value;
    if (oldest) clientPreviewCache.delete(oldest);
  }
  clientPreviewCache.set(url, data);
}

function isFetchablePreviewUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return (
      (u.protocol === "http:" || u.protocol === "https:") &&
      u.hostname.includes(".")
    );
  } catch {
    return false;
  }
}

function getReadablePath(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const path = `${u.pathname === "/" ? "" : u.pathname}${u.search}`;
    return path.length > 52 ? `${path.slice(0, 50)}…` : path;
  } catch {
    return rawUrl;
  }
}

export function LinkPreviewCard({
  url,
  compact = false,
  copied = false,
  onCopy,
  onEdit,
  onRemove,
}: {
  url: string;
  compact?: boolean;
  copied?: boolean;
  onCopy?: () => void;
  onEdit?: () => void;
  onRemove?: () => void;
}) {
  const domain = getDomain(url);
  const pathText = getReadablePath(url);
  const [preview, setPreview] = useState<PreviewPayload | null>(
    () => clientPreviewCache.get(url) ?? null,
  );
  const [loading, setLoading] = useState(
    () => !clientPreviewCache.has(url) && isFetchablePreviewUrl(url),
  );
  const [imgFailed, setImgFailed] = useState(false);
  const [faviconFailed, setFaviconFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
    setFaviconFailed(false);
    const cached = clientPreviewCache.get(url);
    if (cached) {
      setPreview(cached);
      setLoading(false);
      return;
    }
    if (!isFetchablePreviewUrl(url)) {
      setPreview(null);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    const timer = window.setTimeout(() => {
      void fetch(`/api/link-preview?url=${encodeURIComponent(url)}`, {
        signal: controller.signal,
      })
        .then((res) =>
          res.ok ? (res.json() as Promise<PreviewPayload>) : null,
        )
        .then((data) => {
          if (controller.signal.aborted) return;
          if (data && (data.title || data.description || data.imageUrl)) {
            setClientPreviewCache(url, data);
          }
          setPreview(data);
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setLoading(false);
        });
    }, FETCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [url]);

  const showImage = Boolean(preview?.imageUrl && !imgFailed);
  const showFavicon = Boolean(preview?.faviconUrl && !faviconFailed);
  const hasRichMeta = Boolean(
    preview?.title || preview?.description || showImage,
  );
  const siteLabel = preview?.siteName || domain;
  const displayUrlFooter = hasRichMeta
    ? siteLabel.toLowerCase() === domain.toLowerCase() && pathText
      ? pathText
      : `${domain}${pathText}`
    : pathText || domain;

  if (!compact && !hasRichMeta) {
    return (
      <div className="group flex flex-wrap items-center justify-between gap-2 rounded-[18px] border border-[#e5ddd0] bg-white px-3.5 py-2.5 transition-colors hover:border-[#d2c6b2]">
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="flex min-w-0 flex-1 items-center gap-2.5 focus-visible:outline-none"
        >
          {showFavicon ? (
            <img
              src={preview?.faviconUrl ?? undefined}
              alt=""
              onError={() => setFaviconFailed(true)}
              className="h-4 w-4 shrink-0 rounded-[4px] object-contain"
            />
          ) : (
            <Globe className="h-4 w-4 shrink-0 text-[#7a7164]" />
          )}
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-1.5 truncate text-[13px] font-semibold text-[#181614] group-hover:underline group-hover:decoration-[#d6b22d] group-hover:underline-offset-2">
              <span className="truncate">{domain}</span>
              {loading && (
                <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#d6b22d] motion-reduce:animate-none" />
              )}
            </p>
            {pathText && (
              <p
                dir="ltr"
                className="truncate font-mono text-[11px] text-[#6e6659]"
              >
                {pathText}
              </p>
            )}
          </div>
        </a>

        <div className="flex shrink-0 items-center gap-0.5">
          {onCopy && (
            <button
              type="button"
              onClick={onCopy}
              aria-label={`Copy ${domain} URL`}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-700" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          )}
          {onEdit && (
            <button
              type="button"
              onClick={onEdit}
              aria-label={`Edit ${domain} URL`}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          )}
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            aria-label={`Open ${domain}`}
            className="inline-flex h-8 items-center gap-1 rounded-full border border-[#e3dbcd] bg-[#faf7f1] px-2.5 text-[11px] font-semibold text-[#181614] transition-colors hover:bg-[#f1ebdf]"
          >
            Open
            <ExternalLink className="h-3 w-3" />
          </a>
          {onRemove && (
            <button
              type="button"
              onClick={onRemove}
              aria-label={`Remove ${domain} URL`}
              className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-rose-50 hover:text-rose-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="group overflow-hidden rounded-[18px] border border-[#e5ddd0] bg-white transition-colors hover:border-[#d2c6b2]">
      <div
        className={`flex ${compact ? "items-center" : "flex-col sm:flex-row"}`}
      >
        {showImage && (
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className={`relative block shrink-0 overflow-hidden bg-[#f4efe6] ${
              compact
                ? "h-16 w-20"
                : "h-40 w-full border-b border-[#ece5d7] sm:h-auto sm:w-40 sm:border-r sm:border-b-0"
            }`}
          >
            <img
              src={preview?.imageUrl ?? undefined}
              alt={preview?.title || domain}
              onError={() => setImgFailed(true)}
              className="h-full w-full object-cover"
            />
          </a>
        )}

        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2 p-3">
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="block min-w-0 space-y-0.5 focus-visible:outline-none"
          >
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-[#635b50]">
              {showFavicon ? (
                <img
                  src={preview?.faviconUrl ?? undefined}
                  alt=""
                  onError={() => setFaviconFailed(true)}
                  className="h-3.5 w-3.5 shrink-0 rounded-[4px] object-contain"
                />
              ) : (
                <Globe className="h-3.5 w-3.5 shrink-0 text-[#7a7164]" />
              )}
              <span className="truncate">{siteLabel}</span>
              {loading && (
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#d6b22d] motion-reduce:animate-none" />
              )}
            </div>

            <p
              dir="auto"
              className={`font-semibold leading-snug text-[#181614] group-hover:underline group-hover:decoration-[#d6b22d] group-hover:underline-offset-2 ${
                compact ? "line-clamp-1 text-xs" : "line-clamp-2 text-[13.5px]"
              }`}
            >
              {preview?.title || domain}
            </p>

            {preview?.description && !compact && (
              <p
                dir="auto"
                className="line-clamp-2 text-xs leading-relaxed text-[#5c554a]"
              >
                {preview.description}
              </p>
            )}
          </a>

          {!compact && (onCopy || onEdit || onRemove) && (
            <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
              <span
                dir="ltr"
                title={url}
                className="min-w-0 flex-1 truncate font-mono text-[10.5px] text-[#787063]"
              >
                {displayUrlFooter}
              </span>

              <div className="flex shrink-0 items-center gap-0.5">
                {onCopy && (
                  <button
                    type="button"
                    onClick={onCopy}
                    aria-label={`Copy ${domain} URL`}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                  >
                    {copied ? (
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
                {onEdit && (
                  <button
                    type="button"
                    onClick={onEdit}
                    aria-label={`Edit ${domain} URL`}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-[#f2ede3] hover:text-[#181614]"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                )}
                <a
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${domain}`}
                  className="inline-flex h-8 items-center gap-1 rounded-full border border-[#e3dbcd] bg-[#faf7f1] px-2.5 text-[11px] font-semibold text-[#181614] transition-colors hover:bg-[#f1ebdf]"
                >
                  Open
                  <ExternalLink className="h-3 w-3" />
                </a>
                {onRemove && (
                  <button
                    type="button"
                    onClick={onRemove}
                    aria-label={`Remove ${domain} URL`}
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#6e6659] transition-colors hover:bg-rose-50 hover:text-rose-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>
          )}

          {compact && onRemove && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onRemove}
                aria-label={`Remove ${domain}`}
                className="flex h-7 w-7 items-center justify-center rounded-full text-[#6a6359] hover:bg-rose-50 hover:text-rose-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
