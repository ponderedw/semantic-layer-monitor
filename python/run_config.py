"""Runs one function of the person's own monitor_config.py. Called by server/hooks.ts.

    python3 run_config.py <config file> <function>     arguments as a JSON list on stdin

Prints one JSON object: {"value": ...}, or {"denied": "why"} when the function raised PermissionError.
"""
import importlib.util
import json
import os
import sys

# Only the answer goes to stdout. Whatever the config prints goes to the log.
answer = os.fdopen(os.dup(1), 'w')
os.dup2(2, 1)
sys.dont_write_bytecode = True

path, function = sys.argv[1:3]
sys.path.insert(0, os.path.dirname(os.path.abspath(path)))
spec = importlib.util.spec_from_file_location('monitor_config', path)
config = importlib.util.module_from_spec(spec)
spec.loader.exec_module(config)

if function == '--describe':
    result = {'value': {
        'SSO': getattr(config, 'SSO', {}),
        'OPA': getattr(config, 'OPA', {}),
        'functions': [f for f in ('user_attributes', 'opa_input', 'security_context', 'security_overview', 'cube_groups', 'attribute_values') if callable(getattr(config, f, None))],
    }}
else:
    try:
        result = {'value': getattr(config, function)(*json.load(sys.stdin))}
    except PermissionError as err:
        result = {'denied': str(err) or 'Your account has no access.'}

# default=str: dates and the like become text.
json.dump(result, answer, default=str)
answer.close()
