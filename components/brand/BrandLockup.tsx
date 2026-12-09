import { BRAND_NAME } from "@/lib/brand";
import { AtlasMark } from "./AtlasMark";

/** Compact wordmark, inherited text colour, Tide mark. Do not add the long expansion to chrome. */
export function BrandLockup({ className = "", alive = true }: { className?: string; alive?: boolean }) {
  return (
    <span className={`atlas-lockup ${className}`}>
      <AtlasMark className="atlas-lockup-mark" tone="tide" alive={alive} />
      <span>{BRAND_NAME}</span>
    </span>
  );
}
