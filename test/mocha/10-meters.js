/*!
 * Copyright (c) 2021-2022 Digital Bazaar, Inc. All rights reserved.
 */
import {generateId} from './helpers.js';
import {meters} from '@bedrock/meter';
import {setTimeout} from 'node:timers/promises';

describe('meters', () => {
  describe('insert', () => {
    it('insert', async () => {
      const meter = {id: await generateId()};
      const record = await meters.insert({meter});
      should.exist(record);
    });
    it('should throw duplicate error when inserting same meter id again',
      async () => {
        const meter = {id: 'z19zMxFgrtXrR3RArhogVQ78T'};
        // insert meter
        const record = await meters.insert({meter});
        should.exist(record);

        let err;
        let record2;
        try {
          // try inserting same meter id again
          record2 = await meters.insert({meter});
        } catch(e) {
          err = e;
        }
        should.exist(err);
        should.not.exist(record2);
        err.name.should.equal('DuplicateError');
        err.details.httpStatusCode.should.equal(409);
      });
  });

  describe('get', () => {
    it('get', async () => {
      // insert - get - check
      const meter = {id: await generateId()};
      const _insert = await meters.insert({meter});
      const _get = await meters.get({id: _insert.meter.id});
      should.exist(_get);
      _get.meter.id.should.equal(_insert.meter.id);
    });
  });

  describe('update', () => {
    it('update - none', async () => {
      // insert - get - update - get
      const meter = {id: await generateId()};
      const _insert = await meters.insert({meter});
      const _get = await meters.get({id: _insert.meter.id});
      should.exist(_get);
      _get.meter.id.should.equal(_insert.meter.id);
      // wait to ensure new record time
      await setTimeout(1);
      _get.meter.sequence++;
      await meters.update({meter: _get.meter});
      const _get2 = await meters.get({id: _insert.meter.id});
      should.exist(_get2);
      _get2.meter.id.should.equal(_insert.meter.id);
      // check updated and meters equal
      _get2.meta.updated.should.be.above(_get.meta.updated);
      _get.meter.should.deep.equal(_get2.meter);
    });
    it('update - controller', async () => {
      // insert - get - update - get
      const meter = {id: await generateId()};
      const _insert = await meters.insert({meter});
      const _get = await meters.get({id: _insert.meter.id});
      should.exist(_get);
      _get.meter.id.should.equal(_insert.meter.id);
      // updated meter
      const meter2 = {
        ..._get.meter,
        sequence: _get.meter.sequence + 1,
        controller: 'c2'
      };
      // wait to ensure new record time
      await setTimeout(1);
      await meters.update({meter: meter2});
      const _get2 = await meters.get({id: _insert.meter.id});
      should.exist(_get2);
      _get2.meter.id.should.equal(_insert.meter.id);
      // check updated and meters equal
      _get2.meta.updated.should.be.above(_get.meta.updated);
      _get2.meter.should.not.deep.equal(_get.meter);
      _get2.meter.controller.should.equal('c2');
    });
    it('should throw error when updating meter that does not exist in database',
      async () => {
        const meterNotInDB = 'z19zKimKrgcq16vgCjfYaExub';
        const meter = {id: meterNotInDB, sequence: 0};

        let err;
        let res;
        try {
          res = await meters.update({meter});
        } catch(e) {
          err = e;
        }
        should.exist(err);
        should.not.exist(res);
        err.name.should.equal('InvalidStateError');
        err.details.httpStatusCode.should.equal(409);
      });
  });

  describe('remove', () => {
    it('check removed', async () => {
      // insert - get - remove - get
      const meter = {id: await generateId()};
      const _insert = await meters.insert({meter});
      const _get = await meters.get({id: _insert.meter.id});
      should.exist(_get);
      _get.meter.id.should.equal(_insert.meter.id);
      await meters.remove({id: _insert.meter.id});
      // check removed
      let err;
      try {
        await meters.get({id: _insert.meter.id});
      } catch(e) {
        err = e;
      }
      should.exist(err);
      err.name.should.equal('NotFoundError');
    });
  });

  describe('use', () => {
    it('sets storage and adds operations', async () => {
      const {meter} = await meters.insert({meter: {id: await generateId()}});
      meter.sequence++;
      await meters.use({meter, newUsage: {storage: 8, operations: 3}});

      meter.sequence++;
      let err;
      let res;
      try {
        res = await meters.use({meter, newUsage: {storage: 2, operations: 4}});
      } catch(e) {
        err = e;
      }
      should.not.exist(err);
      should.exist(res);
      res.meter.id.should.equal(meter.id);
      res.meter.sequence.should.equal(2);
      res.meta.usage.storage.should.equal(2);
      res.meta.usage.operations.should.equal(7);

      const record = await meters.get({id: meter.id});
      record.meter.sequence.should.equal(2);
      record.meta.usage.storage.should.equal(2);
      record.meta.usage.operations.should.equal(7);
    });
    it('rejects repeated and skipped sequences without recording usage',
      async () => {
        const id = await generateId();
        const {meter} = await meters.insert({meter: {id}});
        meter.sequence++;
        await meters.use({meter, newUsage: {storage: 8, operations: 3}});

        for(const sequence of [meter.sequence, meter.sequence + 2]) {
          let err;
          let res;
          try {
            res = await meters.use({
              meter: {...meter, sequence},
              newUsage: {storage: 2, operations: 3}
            });
          } catch(e) {
            err = e;
          }
          should.not.exist(res);
          should.exist(err);
          err.name.should.equal('InvalidStateError');
          err.details.httpStatusCode.should.equal(409);
        }

        const record = await meters.get({id});
        record.meter.sequence.should.equal(1);
        record.meta.usage.storage.should.equal(8);
        record.meta.usage.operations.should.equal(3);
      });
    it('rejects a report that would overflow operations', async () => {
      const {meter} = await meters.insert({meter: {id: await generateId()}});
      meter.sequence++;
      await meters.use({
        meter, newUsage: {storage: 8, operations: Number.MAX_SAFE_INTEGER}
      });

      meter.sequence++;
      let err;
      let res;
      try {
        res = await meters.use({meter, newUsage: {storage: 2, operations: 1}});
      } catch(e) {
        err = e;
      }
      should.not.exist(res);
      should.exist(err);
      err.name.should.equal('InvalidStateError');
      err.details.httpStatusCode.should.equal(409);

      const record = await meters.get({id: meter.id});
      record.meter.sequence.should.equal(1);
      record.meta.usage.storage.should.equal(8);
      record.meta.usage.operations.should.equal(Number.MAX_SAFE_INTEGER);
    });
    it('should throw error if "meter" param is not passed', async () => {
      let err;
      let res;
      try {
        res = await meters.use({});
      } catch(e) {
        err = e;
      }
      should.not.exist(res);
      should.exist(err);
      err.name.should.equal('AssertionError');
    });
    it('should throw error if "newUsage" param is not passed', async () => {
      let err;
      let res;
      const meter = {id: 'z19zMxFgrtXrR3RArhogVQ78T'};
      try {
        res = await meters.use({meter});
      } catch(e) {
        err = e;
      }
      should.not.exist(res);
      should.exist(err);
      err.name.should.equal('AssertionError');
    });
    it('should throw error if "newUsage.storage" is not a number', async () => {
      let err;
      let res;
      const meter = {id: 'z19zMxFgrtXrR3RArhogVQ78T'};
      const newUsage = {
        storage: 'NOT-A-NUMBER'
      };
      try {
        res = await meters.use({meter, newUsage});
      } catch(e) {
        err = e;
      }
      should.not.exist(res);
      should.exist(err);
      err.name.should.equal('AssertionError');
    });
    it('should throw error if "newUsage.operations" is not a number',
      async () => {
        let err;
        let res;
        const meter = {id: 'z19zMxFgrtXrR3RArhogVQ78T'};
        const newUsage = {
          storage: 1,
          operations: 'NOT-A-NUMBER'
        };
        try {
          res = await meters.use({meter, newUsage});
        } catch(e) {
          err = e;
        }
        should.not.exist(res);
        should.exist(err);
        err.name.should.equal('AssertionError');
      });
  });
});
