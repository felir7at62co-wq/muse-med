/** Calendar check shared by the stored ADX topics and the selection source readers. */
/**
 * @param {unknown} value Requested Beijing calendar date.
 * @returns {boolean} Whether the date exists and is in the station's supported range.
 */
export const adxDay=value=>typeof value==='string'&&/^20\d{2}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))
 &&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;
