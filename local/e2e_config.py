"""Used by local/e2e.ts to test MONITOR_CONFIG."""
import os

SSO = {'label': 'Test Login', 'issuer': os.environ['TEST_ISSUER'], 'client_id': 'semantic-layer-monitor',
       'client_secret': 'local-only-client-secret', 'scope': 'openid profile email groups params', 'token_auth': 'basic',
       'assume_url': os.environ['TEST_ISSUER'].replace('/oidc', '/users/{id}/edit'), 'assume_hint': 'Choose Be them there.', 'revert_hint': 'Choose Stop being them there.'}
OPA = {'url': os.environ['TEST_OPA'], 'token': 'opa-token', 'path': 'authz/permissions', 'overview_path': 'authz/overview'}


def user_attributes(userinfo):
    print('printing must not break the answer')
    params = userinfo.get('params') or {}
    return {'school_ids': params.get('school_ids'), 'badge': params.get('badge'), 'role': userinfo['groups'][0], 'groups': []}


def security_context(user, decision):
    if decision['comment']:
        raise PermissionError(decision['comment'])
    return decision['result']


def security_overview(overview):
    return [{'title': 'Groups by role', 'columns': ['Role', 'Groups'], 'rows': [[r, g] for r, g in overview['roles'].items()]},
            {'title': 'Jobs', 'columns': ['Job'], 'rows': []}]


def cube_groups(overview):
    return sorted({group for groups in overview['roles'].values() for group in groups})


def attribute_values(overview):
    return {'role': ['district_admin', 'school_staff']}
