import { useMemo } from "react";
import qrcode from "qrcode-generator";

/**
 * A QR for something someone should be able to reach without typing it. Drawn as one SVG path rather than a grid of
 * rects, because a phone camera reads a path just as well and the markup stays small enough to inline.
 *
 * Error correction is medium: high enough to survive a phone screen photographed at an angle, low enough that a long
 * invite URL still fits in a module size a camera can resolve.
 */
export function QrCode({
  value,
  size = 168,
  className,
  title,
}: {
  value: string;
  size?: number;
  className?: string;
  title?: string;
}) {
  const path = useMemo(() => {
    try {
      // Type number 0 lets the encoder pick the smallest version the content fits into.
      const qr = qrcode(0, "M");
      qr.addData(value);
      qr.make();
      const count = qr.getModuleCount();
      const parts: string[] = [];
      for (let row = 0; row < count; row += 1) {
        for (let column = 0; column < count; column += 1) {
          if (qr.isDark(row, column)) parts.push(`M${column} ${row}h1v1h-1z`);
        }
      }
      return { d: parts.join(""), count };
    } catch {
      // A value too long for any version has no QR; the caller still shows the link itself.
      return null;
    }
  }, [value]);

  if (!path) return null;

  return (
    <svg
      width={size}
      height={size}
      viewBox={`-1 -1 ${path.count + 2} ${path.count + 2}`}
      className={className}
      role="img"
      aria-label={title || "QR code"}
      shapeRendering="crispEdges"
    >
      {/* A quiet zone in white, because a QR read off a dark background needs the margin to be light too. */}
      <rect
        x={-1}
        y={-1}
        width={path.count + 2}
        height={path.count + 2}
        fill="#ffffff"
      />
      <path d={path.d} fill="#000000" />
    </svg>
  );
}
