/** The compact envelope stays legible in a collapsed sidebar and in browser tabs. */
export function BrandTile({ size = 28 }: { size?: number }) {
  return <img src="/mark.svg" width={size} height={Math.round(size * 0.75)} className="brand-tile" alt="" />;
}

export function BrandMark({ sub, hideText, size = 32 }: { sub?: boolean; hideText?: boolean; size?: number }) {
  return (
    <span className="brand-mark flex items-center gap-[6px] min-w-0">
      <BrandTile size={size} />
      {!hideText && (
        <span className="min-w-0 leading-tight">
          <span className="block text-fg font-bold tracking-[-0.052em]" style={{ fontSize: size * 0.54 }}>Orangepost</span>
          {sub && <span className="block text-[12px] text-muted">Email on Cloudflare</span>}
        </span>
      )}
    </span>
  );
}
