"""How this monitor signs people in, and what it tells Cube about them.

Copy to config/monitor_config.py, which git ignores, and set MONITOR_CONFIG in .env.
Every part is optional: what you leave out keeps coming from the environment.
SSO and OPA are read once, at the start. The functions run fresh each time, so edits apply right away.
Only Python's standard library is there; build your own image on top of this one to add packages.
"""
import os

SSO = {
    'label': 'Acme ID',  # on the sign-in button
    'issuer': 'https://id.example.com',
    'client_id': os.environ['OIDC_CLIENT_ID'],
    'client_secret': os.environ['OIDC_CLIENT_SECRET'],
    'scope': 'openid profile email groups params',
    'token_auth': 'basic',  # basic, post or none: as set in the provider
    # Where ADMIN_GROUPS can assume another user, if the provider has that, and what to do there.
    # 'assume_url': 'https://id.example.com/users/{id}',
    # 'assume_hint': 'Choose Assume this person there.',
    # 'revert_hint': 'Choose Back to my account there.',
}

# Leave out to work without OPA.
OPA = {
    'url': os.environ.get('OPA_URL', ''),
    'token': os.environ.get('OPA_TOKEN', ''),
    'path': 'authz/permissions',  # data.authz.permissions
    # 'overview_path': 'authz/overview',  # tables for the Security page, which ADMIN_GROUPS may see
}


def user_attributes(userinfo):
    """Runs at sign-in. Takes what the provider sent, returns the attributes to keep.

    An attribute that is None shows as "not sent" on the Security page.
    Return 'groups' too, or the provider's own groups are used.
    Raise PermissionError('why') to turn someone away.
    """
    params = userinfo.get('params') or {}
    return {
        'department': params.get('department'),
        'region': params.get('region'),
    }


def opa_input(user):
    """What to send to OPA as `input`. Without this function: {'user': user}."""
    return {'user': user, 'resource': {'system': 'cube'}}


def security_context(user, decision):
    """What Cube gets: 'groups' for access policies, the rest as attributes for their filters.

    `decision` is OPA's result, or None without OPA. Raise PermissionError('why') to refuse.
    Without this function OPA must answer {"groups": [...], "attributes": {...}},
    and may add "allow": false with a "reason".
    """
    if decision is None:
        return user
    if decision.get('reason'):
        raise PermissionError(decision['reason'])
    return {**user, 'groups': decision['groups']}


def security_overview(overview):
    """Turns what OPA returned at overview_path into tables for the Security page.

    Without this function OPA must return this shape itself.
    """
    return [{
        'title': 'Groups by department',
        'note': 'Optional text under the title.',
        'columns': ['Department', 'Groups'],
        'rows': [[department, groups] for department, groups in overview['department_to_groups'].items()],
    }]


def cube_groups(overview):
    """The groups your access policies are written for, from what OPA returned at overview_path.

    The info panel asks Cube what each of them gets. Without this function it shows only the person's own groups.
    """
    return sorted({group for groups in overview['department_to_groups'].values() for group in groups})


def attribute_values(overview):
    """Values to suggest when an admin tries other attributes in Ask, by attribute name."""
    return {'department': sorted(overview['department_to_groups'])}
