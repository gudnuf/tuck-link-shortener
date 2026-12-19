# Generated from wallet.v1.schema.json by contract/contract.sh. Do not edit.

SCHEMA = {'$schema': 'https://json-schema.org/draft/2020-12/schema',
 '$id': 'https://tuck.invalid/contract/wallet.v1.schema.json',
 'title': 'WalletContractV1',
 'description': 'Private Worker to wallet interface, version 1. Server to server only; '
                'nothing here is sent to a browser. Every request carries '
                '`Authorization: Bearer <shared secret>`. Routes: `POST /v1/settle` '
                '(SettleRequest -> OrderResult), `GET /v1/orders/{order_id}` (-> '
                'OrderResult), `GET /v1/orders/{order_id}/change` (-> ChangeClaim), '
                '`GET /v1/balance` (-> WalletBalance). Any other non-2xx response body '
                'is an ErrorResponse. Every object rejects unknown properties. A '
                'property is optional only where the schema leaves it out of '
                '`required`; an optional property is never null. A nullable property '
                'is always present.',
 '$defs': {'OrderId': {'description': 'Idempotency key chosen by the Worker, one per '
                                      'order. A repeated settle with the same order_id '
                                      'returns the stored result.',
                       'type': 'string',
                       'pattern': '^ord_[0-9a-z]{26}$'},
           'CashuToken': {'description': 'A serialized Cashu token (V3 `cashuA` or V4 '
                                         '`cashuB`). Bearer value: never logged, never '
                                         'stored by the Worker.',
                          'type': 'string',
                          'minLength': 7,
                          'maxLength': 16384,
                          'pattern': '^cashu[AB][A-Za-z0-9_=+/-]+$'},
           'PriceSat': {'description': 'Price of an order in whole sats.',
                        'type': 'integer',
                        'minimum': 1,
                        'maximum': 100000},
           'Sat': {'description': 'A non-negative amount in whole sats, bounded by the '
                                  '21M BTC supply so it fits i64 and a JavaScript safe '
                                  'integer.',
                   'type': 'integer',
                   'minimum': 0,
                   'maximum': 2100000000000000},
           'UnixSeconds': {'description': 'Seconds since the Unix epoch, UTC.',
                           'type': 'integer',
                           'minimum': 0,
                           'maximum': 4102444800},
           'Message': {'description': 'Human-readable explanation for logs and '
                                      'operators. Not stable; branch on the code '
                                      'instead.',
                       'type': 'string',
                       'minLength': 1,
                       'maxLength': 500},
           'SettleFailureCode': {'description': 'Why a settle attempt failed. In every '
                                                "case the payer's token was not spent "
                                                'by the wallet.',
                                 'type': 'string',
                                 'enum': ['wrong_mint',
                                          'wrong_unit',
                                          'underpaid',
                                          'already_spent',
                                          'invalid_token',
                                          'mint_unavailable']},
           'ErrorCode': {'description': 'Request-level errors, returned with a non-2xx '
                                        'status.',
                         'type': 'string',
                         'enum': ['unauthorized',
                                  'invalid_request',
                                  'unknown_order',
                                  'order_conflict',
                                  'internal']},
           'SettleRequest': {'description': 'POST /v1/settle. Receive `token` for '
                                            'order `order_id` and keep exactly '
                                            '`price_sat`; the rest becomes claimable '
                                            'change.',
                             'type': 'object',
                             'additionalProperties': False,
                             'required': ['order_id', 'token', 'price_sat'],
                             'properties': {'order_id': {'$ref': '#/$defs/OrderId'},
                                            'token': {'$ref': '#/$defs/CashuToken'},
                                            'price_sat': {'$ref': '#/$defs/PriceSat'}}},
           'OrderPending': {'description': 'The wallet holds a swap record for this '
                                           'order but has no final mint answer yet. '
                                           'The Worker keeps the order `uncertain` and '
                                           'asks again.',
                            'type': 'object',
                            'additionalProperties': False,
                            'required': ['status', 'order_id'],
                            'properties': {'status': {'type': 'string',
                                                      'const': 'pending'},
                                           'order_id': {'$ref': '#/$defs/OrderId'}}},
           'OrderSettled': {'description': 'The mint accepted the swap. received_sat = '
                                           'price_sat + fee_sat + change_sat.',
                            'type': 'object',
                            'additionalProperties': False,
                            'required': ['status',
                                         'order_id',
                                         'price_sat',
                                         'received_sat',
                                         'fee_sat',
                                         'change_sat',
                                         'settled_at'],
                            'properties': {'status': {'type': 'string',
                                                      'const': 'settled'},
                                           'order_id': {'$ref': '#/$defs/OrderId'},
                                           'price_sat': {'$ref': '#/$defs/PriceSat'},
                                           'received_sat': {'$ref': '#/$defs/Sat'},
                                           'fee_sat': {'$ref': '#/$defs/Sat'},
                                           'change_sat': {'$ref': '#/$defs/Sat'},
                                           'settled_at': {'$ref': '#/$defs/UnixSeconds'}}},
           'OrderFailed': {'description': "Settlement did not happen and the payer's "
                                          'token is unspent. The Worker returns the '
                                          'order to `reserved`.',
                           'type': 'object',
                           'additionalProperties': False,
                           'required': ['status', 'order_id', 'code', 'message'],
                           'properties': {'status': {'type': 'string',
                                                     'const': 'failed'},
                                          'order_id': {'$ref': '#/$defs/OrderId'},
                                          'code': {'$ref': '#/$defs/SettleFailureCode'},
                                          'message': {'$ref': '#/$defs/Message'},
                                          'retry_after_s': {'description': 'Optional. '
                                                                           'Present '
                                                                           'only with '
                                                                           '`mint_unavailable`.',
                                                            'type': 'integer',
                                                            'minimum': 1,
                                                            'maximum': 3600}}},
           'OrderResult': {'description': 'Response to POST /v1/settle and GET '
                                          '/v1/orders/{order_id}, tagged by `status`.',
                           'oneOf': [{'$ref': '#/$defs/OrderPending'},
                                     {'$ref': '#/$defs/OrderSettled'},
                                     {'$ref': '#/$defs/OrderFailed'}]},
           'ChangeState': {'description': 'available: token is claimable. none: the '
                                          'order had no change. spent: NUT-07 reports '
                                          'the change spent; the token was purged. '
                                          'expired: the 7-day claim window ended.',
                           'type': 'string',
                           'enum': ['available', 'none', 'spent', 'expired']},
           'ChangeClaim': {'description': 'GET /v1/orders/{order_id}/change, for a '
                                          'settled order. Idempotent: returns the same '
                                          'token until it is spent or expires.',
                           'type': 'object',
                           'additionalProperties': False,
                           'required': ['order_id',
                                        'state',
                                        'change_sat',
                                        'token',
                                        'expires_at'],
                           'properties': {'order_id': {'$ref': '#/$defs/OrderId'},
                                          'state': {'$ref': '#/$defs/ChangeState'},
                                          'change_sat': {'$ref': '#/$defs/Sat'},
                                          'token': {'description': 'Nullable, always '
                                                                   'present. A token '
                                                                   'only when state is '
                                                                   '`available`, '
                                                                   'otherwise null.',
                                                    'anyOf': [{'$ref': '#/$defs/CashuToken'},
                                                              {'type': 'null'}]},
                                          'expires_at': {'description': 'Nullable, '
                                                                        'always '
                                                                        'present. End '
                                                                        'of the claim '
                                                                        'window; null '
                                                                        'when state is '
                                                                        '`none`.',
                                                         'anyOf': [{'$ref': '#/$defs/UnixSeconds'},
                                                                   {'type': 'null'}]}}},
           'WalletBalance': {'description': 'GET /v1/balance: what the merchant holds, '
                                            "from the wallet's own proof store and "
                                            'order ledger.',
                             'type': 'object',
                             'additionalProperties': False,
                             'required': ['merchant_sat', 'owed_sat'],
                             'properties': {'merchant_sat': {'$ref': '#/$defs/Sat'},
                                            'owed_sat': {'description': 'Unclaimed '
                                                                        'change the '
                                                                        'merchant '
                                                                        'holds for '
                                                                        'payers, not '
                                                                        'counted in '
                                                                        'merchant_sat.',
                                                         '$ref': '#/$defs/Sat'}}},
           'ErrorResponse': {'description': 'Body of every non-2xx response.',
                             'type': 'object',
                             'additionalProperties': False,
                             'required': ['code', 'message'],
                             'properties': {'code': {'$ref': '#/$defs/ErrorCode'},
                                            'message': {'$ref': '#/$defs/Message'}}}}}
