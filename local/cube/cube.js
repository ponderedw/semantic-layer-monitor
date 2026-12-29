// Configuration of the local sample Cube (v1.8.21).
module.exports = {
  // Cube Core has no groups until this is defined: without it, every
  // access_policy written for a named group denies everyone.
  contextToGroups: ({ securityContext }) => securityContext?.groups || [],
};
