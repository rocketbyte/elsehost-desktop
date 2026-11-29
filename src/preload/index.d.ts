import type { ElsehostApi } from '../shared/types'

declare global {
  interface Window {
    elsehost: ElsehostApi
  }
}
