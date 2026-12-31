module.exports = {
  // The Playground and the SQL API bring no groups: they see everything here, as the admin does.
  contextToGroups: ({ securityContext }) => securityContext?.groups || ['admin'],
};
