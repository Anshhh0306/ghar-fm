export function photoSize(width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale))
  };
}

export async function jpeg(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const canvas = document.createElement("canvas");
    Object.assign(canvas, photoSize(bitmap.width, bitmap.height));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    for (let quality = 82; quality > 0; quality -= 8) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality / 100));
      if (!blob || blob.type !== "image/jpeg") break;
      if (blob.size < 2_000_000) return blob;
    }
  } catch {
    throw new Error("badPhoto");
  } finally {
    bitmap?.close();
  }
  throw new Error("badPhoto");
}
