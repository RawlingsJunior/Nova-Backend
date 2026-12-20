// Only pass fixed SQL column references here. A user can have multiple roles.
const nonAdminAccount = column => `NOT EXISTS (
  SELECT 1 FROM user_roles privileged
  WHERE privileged.user_id = ${column} AND privileged.role IN ('admin', 'super_admin')
)`;

const accountScope = (actor, column) =>
  actor.role === 'super_admin' ? 'TRUE' : nonAdminAccount(column);

module.exports = { nonAdminAccount, accountScope };
