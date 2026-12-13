/** ES2020 互換の hasOwnProperty（Object.hasOwn は ES2022 のため使わない）。 */
export function hasOwn(obj: object, key: PropertyKey): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}
