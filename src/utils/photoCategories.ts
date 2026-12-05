export const PHOTO_CATEGORY_SEPARATOR = ", ";

const parseJsonList = (value: string): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
};

const toList = (value: unknown): unknown[] => {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string") return [];
  const parsed = value.trim().startsWith("[") ? parseJsonList(value) : undefined;
  return Array.isArray(parsed) ? parsed : [value];
};

export const parsePhotoCategories = (
  categories: unknown,
  category: unknown
): string[] => {
  const source = categories !== undefined && categories !== "" ? categories : category;
  const names = toList(source)
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean);
  return Array.from(new Set(names));
};

export const joinPhotoCategories = (categories: string[]): string =>
  categories.join(PHOTO_CATEGORY_SEPARATOR);
