import { sep } from 'path'

/** @param {string} decodedUrlPath */
export function isRejectedUrlPath(decodedUrlPath) {
  return decodedUrlPath.includes('\0') || decodedUrlPath.includes('\\')
}

/**
 * @param {string} filePath
 * @param {string} base Resolved absolute content base directory
 */
export function isInsideContentBase(filePath, base) {
  if (filePath === base) {
    return true
  }
  const pathSep = base.includes('\\') || filePath.includes('\\') ? '\\' : sep
  const prefix = base.endsWith(pathSep) ? base : base + pathSep
  return filePath.startsWith(prefix)
}
