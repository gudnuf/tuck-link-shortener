"""Print the schema as a Python module, so the Worker can bundle it as code.

Usage: python embed_schema.py contract/wallet.v1.schema.json > wallet_schema.py
"""

import json
import pprint
import sys

with open(sys.argv[1], encoding="utf-8") as f:
    schema = json.load(f)

print("# Generated from wallet.v1.schema.json by contract/contract.sh. Do not edit.")
print()
print("SCHEMA = " + pprint.pformat(schema, sort_dicts=False, width=88))
