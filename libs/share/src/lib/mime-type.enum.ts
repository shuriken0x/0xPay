export enum MimeType {
  gif = "image/gif",

  jpeg = "image/jpeg",
  png = "image/png",

  webp = "image/webp",

  txt = "text/plain",

  json = "application/json",

  pdf = "application/pdf",
  docx = "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  odt = "application/vnd.oasis.opendocument.text",
  ott = "application/vnd.oasis.opendocument.text-template",

  zip = "application/zip",
  tar = "application/x-tar",
}

export type FileExtension = keyof typeof MimeType

export const ImageMimeTypes = [
  MimeType.png,
  MimeType.jpeg,
  MimeType.gif,
  MimeType.webp,
  // MimeType.avif,
]
