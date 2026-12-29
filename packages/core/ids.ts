// IDs in paths and pagination may include legacy slugs as well as UUIDs.
// This checks the ID format only. The API still verifies access to the record.
export const recordIdPattern = /^[A-Za-z0-9_-]{1,100}$/;
