export const element = document.createElement('button')

// @ts-expect-error Node globals are outside the browser target.
export const nodeOnly = () => process.cwd()

const labels: Record<string, string> = {}
// @ts-expect-error A key may be absent.
export const label: string = labels['submit']
