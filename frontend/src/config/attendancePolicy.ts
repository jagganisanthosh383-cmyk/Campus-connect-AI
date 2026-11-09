const guidanceDefaultPercent = 75
const configuredValue = import.meta.env.VITE_ATTENDANCE_THRESHOLD_PERCENT?.trim()
const parsedValue = configuredValue ? Number(configuredValue) : Number.NaN

const hasValidConfiguredValue = Number.isFinite(parsedValue) && parsedValue > 0 && parsedValue <= 100

export const attendancePolicy = {
  thresholdPercent: hasValidConfiguredValue ? parsedValue : guidanceDefaultPercent,
  isConfigured: hasValidConfiguredValue,
  guidanceDefaultPercent,
}
