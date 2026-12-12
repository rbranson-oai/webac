import type { InstancedBufferAttribute } from 'three';

/**
 * The CPU has rewritten rows [0, count). The rest of the buffer is spare
 * capacity. A hidden mesh can be rewritten many times before three uploads
 * it, so replace the pending range instead of accumulating one per frame.
 */
export function markInstanceRows(attribute: InstancedBufferAttribute, count: number): void {
  // Clearing a still-pending range on an empty draw would request a full upload.
  if (count === 0) return;
  attribute.clearUpdateRanges();
  if (count < attribute.count) attribute.addUpdateRange(0, count * attribute.itemSize);
  attribute.needsUpdate = true;
}
