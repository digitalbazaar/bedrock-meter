/*!
 * Copyright (c) 2021-2025 Digital Bazaar, Inc. All rights reserved.
 */
import * as bedrock from '@bedrock/core';
import * as database from '@bedrock/mongodb';
import assert from 'assert-plus';
import {IdDecoder} from 'bnid';

const {config, util: {BedrockError}} = bedrock;

// base58-multibase decoder for efficiently storaging meter IDs
const idDecoder = new IdDecoder({
  encoding: 'base58',
  multibase: true,
  multihash: true,
  expectedSize: 16
});

bedrock.events.on('bedrock-mongodb.ready', async () => {
  await database.openCollections(['meter-meter']);

  await database.createIndexes([{
    collection: 'meter-meter',
    fields: {'meter.id': 1},
    options: {unique: true}
  }]);

  await _insertMeters({meters: config.meter.initialMeters});
});

/**
 * An object containing information on the query plan.
 *
 * @typedef {object} ExplainObject
 */

/**
 * Insert a meter record.
 *
 * @param {object} options - Options to use.
 * @param {object} options.meter - The meter to insert.
 *
 * @returns {Promise<object>} The meter record.
 */
export async function insert({meter} = {}) {
  assert.object(meter, 'meter');
  assert.string(meter.id, 'meter.id');

  // store record
  const now = Date.now();
  const meta = {created: now, updated: now};
  const record = {
    meter: {
      ...meter,
      sequence: 0,
      // use `Buffer` for storing `id` more efficiently
      id: _decodeMeterId(meter.id)
    },
    meta
  };

  try {
    const collection = database.collections['meter-meter'];
    await collection.insertOne(record);
    record.meter.id = meter.id;
  } catch(e) {
    if(!database.isDuplicateError(e)) {
      throw e;
    }
    throw new BedrockError(
      'Duplicate meter.',
      'DuplicateError', {
        public: true,
        httpStatusCode: 409
      }, e);
  }

  return record;
}

/**
 * Update a meter record. Changing the usage stats for a meter can be done
 * here for administrative resets, but for incremental use reporting, use the
 * `use()` API.
 *
 * @param {object} options - Options to use.
 * @param {object} options.meter - The meter id and fields to update.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<boolean | ExplainObject>} Resolves with `true` on update
 *   success or an ExplainObject if `explain=true`.
 */
export async function update({meter, explain = false} = {}) {
  assert.object(meter, 'meter');
  assert.string(meter.id, 'meter.id');
  assert.number(meter.sequence, 'meter.sequence');

  // should only update allow list of properties of the meter
  const collection = database.collections['meter-meter'];
  const query = {
    'meter.id': _decodeMeterId(meter.id),
    'meter.sequence': meter.sequence - 1
  };
  const now = Date.now();
  const $set = {'meta.updated': now};
  for(const p in meter) {
    // skip `id`, it does not change
    if(p === 'id') {
      continue;
    }
    $set[`meter.${p}`] = meter[p];
  }

  if(explain) {
    // 'find().limit(1)' is used here because 'updateOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const cursor = await collection.find(query).limit(1);
    return cursor.explain('executionStats');
  }

  const result = await collection.updateOne(query, {$set});
  if(result.modifiedCount === 0) {
    // no records changed...
    throw new BedrockError(
      'Could not update configuration. ' +
      'Record sequence does not match or meter does not exist.',
      'InvalidStateError', {httpStatusCode: 409, public: true});
  }

  return true;
}

/**
 * Gets a meter record identified by `id`.
 *
 * @param {object} options - Options to use.
 * @param {string} options.id - The ID for the meter.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<object | ExplainObject>} Resolves with the meter record or
 *   an ExplainObject if `explain=true`.
 */
export async function get({id, explain = false} = {}) {
  assert.string(id, 'id');

  const collection = database.collections['meter-meter'];
  const query = {'meter.id': _decodeMeterId(id)};
  const projection = {_id: 0};

  if(explain) {
    // 'find().limit(1)' is used here because 'findOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const cursor = await collection.find(query, {projection}).limit(1);
    return cursor.explain('executionStats');
  }

  const record = await collection.findOne(query, {projection});
  if(!record) {
    throw new BedrockError(
      'Meter not found.',
      'NotFoundError', {
        httpStatusCode: 404,
        public: true
      });
  }
  // return encoded meter ID
  record.meter.id = id;
  return record;
}

/**
 * Removes a meter record identified by `internalId`.
 *
 * @param {object} options - Options to use.
 * @param {string} options.id - The ID for the meter.
 * @param {boolean} [options.explain=false] - An optional explain boolean.
 *
 * @returns {Promise<ExplainObject>} Resolves with the ExplainObject if
 *   `explain=true`.
 */
export async function remove({id, explain = false} = {}) {
  assert.string(id, 'id');

  const collection = database.collections['meter-meter'];
  const query = {'meter.id': _decodeMeterId(id)};

  if(explain) {
    // 'find().limit(1)' is used here because 'deleteOne()' doesn't return a
    // cursor which allows the use of the explain function.
    const cursor = await collection.find(query).limit(1);
    return cursor.explain('executionStats');
  }

  await collection.deleteOne(query);
}

/**
 * Updates the usage for this meter.
 *
 * @param {object} options - Options to use.
 * @param {object} options.meter - The meter to update.
 * @param {object} options.newUsage - The new usage to report:
 *   {number} options.newUsage.storage - The new current total storage for
 *     the meter
 *   {number} options.newUsage.operations - The new additional operations
 *     to add to the meter (deprecated, use `compute` instead)
 *   {number} options.newUsage.compute - The additional compute units to add
 *     to the meter.
 *
 * @returns {Promise<object>} The meter record.
 */
export async function use({meter, newUsage} = {}) {
  assert.object(meter, 'meter');
  assert.string(meter.id, 'meter.id');
  assert.object(newUsage, 'newUsage');
  assert.number(newUsage.storage, 'newUsage.storage');

  const {storage, operations, compute = operations} = newUsage;
  assert.number(compute, 'newUsage.compute');
  const validStorage = Number.isSafeInteger(storage) && storage >= 0;
  const validCompute = Number.isSafeInteger(compute) && compute >= 0;
  if(!validStorage || !validCompute) {
    throw new BedrockError(
      'Usage storage and compute must be nonnegative safe integers.',
      'DataError', {httpStatusCode: 400, public: true});
  }

  const {id, sequence} = meter;
  assert.number(sequence, 'meter.sequence');
  if(!Number.isSafeInteger(sequence)) {
    throw new BedrockError(
      'Meter sequence must be a safe integer.',
      'DataError', {httpStatusCode: 400, public: true});
  }

  const collection = database.collections['meter-meter'];
  const query = {
    'meter.id': _decodeMeterId(id),
    'meter.sequence': sequence - 1,
    $or: [
      {'meta.usage.compute': {$exists: false}},
      {'meta.usage.compute': {$lte: Number.MAX_SAFE_INTEGER - compute}}
    ]
  };
  // 1. update meter database record's storage to use reported number
  // 2. increment meter database record's compute by the given `compute`
  // Note: so compute gets incremented, but storage is just "current use" so
  // its a simple set operation, use $set: storage, $inc: compute

  // Use `findOneAndUpdate` to return the updated meter record from the write.
  const record = await collection.findOneAndUpdate(query, {
    $set: {
      'meter.sequence': sequence,
      'meta.usage.storage': storage,
      'meta.updated': Date.now()
    },
    $inc: {'meta.usage.compute': compute}
  }, {projection: {_id: 0}, returnDocument: 'after'});
  if(!record) {
    const {meter: current} = await get({id});
    if(current.sequence !== sequence - 1) {
      throw new BedrockError(
        'Could not update usage. Record sequence does not match.',
        'InvalidStateError', {httpStatusCode: 409, public: true});
    }
    throw new BedrockError(
      'Meter compute would exceed the supported range.',
      'InvalidStateError', {httpStatusCode: 409, public: true});
  }
  record.meter.id = id;
  return record;
}

function _decodeMeterId(meterId) {
  try {
    return Buffer.from(idDecoder.decode(meterId));
  } catch(e) {
    // wrap invalid meter ID in not found error
    const cause = new BedrockError(
      'Invalid meter ID.',
      'DataError', {
        public: true,
        httpStatusCode: 400
      }, e);
    throw new BedrockError(
      'Meter not found.',
      'NotFoundError', {
        httpStatusCode: 404,
        public: true
      }, cause);
  }
}

export async function _insertMeters({meters}) {
  for(const meter of meters) {
    try {
      await insert({meter});
    } catch(e) {
      if(e.name === 'DuplicateError') {
        // ignore duplicate error
        continue;
      }

      throw e;
    }
  }
}
