import { createApp } from 'vue'
import { Resource } from 'cesium'
import './style.css'
import App from './App.vue'

// HBuilderX / 5+ App 的 WebView 用 file:// 打开页面时，Chromium 的 Fetch API
// 不支持 file 协议（"Fetch API cannot load file:///... URL scheme file is not supported"）。
// XHR 在 WebView 允许本地文件访问时仍可读取 _www 目录里的资源，所以这里只把
// file:// 请求转成 XHR 再包装成 Response；http(s) 等其它协议仍走原生 fetch。
// 必须在 mounted 之前安装，GLB 等资源都是在组件挂载后才请求的。
const isFilePage = typeof location !== 'undefined' && location.protocol === 'file:'

if (isFilePage && typeof window !== 'undefined' && typeof window.fetch === 'function') {
  const nativeFetch = window.fetch.bind(window)

  function toAbsoluteUrl(input) {
    const raw = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input && typeof input.url === 'string'
          ? input.url
          : null

    if (!raw) return null

    try {
      return new URL(raw, location.href).href
    } catch {
      return null
    }
  }

  window.fetch = function fetchWithFileFallback(input, init = {}) {
    const url = toAbsoluteUrl(input)

    // 只接管 file://，其它协议保持原生行为。
    if (!url || !url.startsWith('file:')) {
      return nativeFetch(input, init)
    }

    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const method = String(init.method || (input && input.method) || 'GET').toUpperCase()

      xhr.open(method, url, true)
      xhr.responseType = 'arraybuffer'

      const headers = new Headers(init.headers || (input && input.headers) || undefined)
      headers.forEach((value, name) => xhr.setRequestHeader(name, value))

      const signal = init.signal || (input && input.signal)
      const onAbort = () => xhr.abort()

      xhr.onload = () => {
        // file:// 下 XHR 的 status 为 0，这不代表失败。
        if (xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) {
          const response = new Response(xhr.response, {
            status: 200,
            statusText: 'OK',
            headers: { 'Content-Type': 'application/octet-stream' },
          })
          Object.defineProperty(response, 'url', { value: url })
          resolve(response)
        } else {
          reject(new TypeError(`Failed to fetch ${url} (HTTP ${xhr.status})`))
        }
      }

      xhr.onerror = () => reject(new TypeError(`Failed to fetch ${url}`))
      xhr.onabort = () =>
        reject(new DOMException('The operation was aborted.', 'AbortError'))

      if (signal) {
        if (signal.aborted) {
          reject(new DOMException('The operation was aborted.', 'AbortError'))
          return
        }
        signal.addEventListener('abort', onAbort, { once: true })
      }

      try {
        xhr.send(init.body ?? null)
      } catch (error) {
        reject(error)
      }
    })
  }
}

if (isFilePage) {
  // file:// 页面里的 <img> 会被 Chromium 当成跨域数据，直接上传 WebGL 纹理会报
  // "SecurityError: The image element contains cross-origin data"（典型就是 Cesium 的月球贴图）。
  // 让 Cesium 先通过 XHR 把图片读成 Blob，再用 blob: URL 解码，纹理与页面同源。
  const nativeFetchImage = Resource.prototype.fetchImage
  Resource.prototype.fetchImage = function fetchImageWithBlob(options) {
    return nativeFetchImage.call(this, { ...(options || {}), preferBlob: true })
  }
}

createApp(App).mount('#app')
