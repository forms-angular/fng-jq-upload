'use strict';

// When defaultThumbnail: true is set on a field, existing image attachments must keep the default icon
// rather than requesting thumbnail presigning or streaming from the server.
describe('defaultThumbnail option', function () {
  var elm, scope, $httpBackend, $timeout;

  beforeEach(function () {
    angular.mock.module('formsAngular');
    angular.mock.module('uploadModule');
    angular.mock.module('templates/fileform.html');
  });

  function buildForm(fngJqUploadFormOpts, storedFiles) {
    inject(function ($rootScope, $compile, _$httpBackend_, _$timeout_) {
      $httpBackend = _$httpBackend_;
      $timeout = _$timeout_;
      $httpBackend.whenGET(/\/api\/file\/limits\//).respond({});
      elm = angular.element('<div><form-input formStyle="horizontalCompact" schema="formSchema"></form-input></div>');
      scope = $rootScope.$new();
      scope.modelName = 'person';
      scope.newRecord = false;
      scope.formSchema = {
        directive: 'fng-jq-upload-form',
        fngJqUploadForm: fngJqUploadFormOpts,
        name: 'doc',
        schema: [
          { name: 'doc.filename', type: 'text' },
          { name: 'doc.size', type: 'number' },
        ],
        type: 'text',
        id: 'f_doc',
        label: 'Doc',
      };
      scope.record = { doc: storedFiles };
      $compile(elm)(scope);
      scope.phase = 'ready';
      scope.$digest();
    });
  }

  afterEach(function () {
    if ($httpBackend) {
      $httpBackend.verifyNoOutstandingExpectation();
    }
  });

  it('omits thumbnailId from batched presign requests for S3 images when defaultThumbnail is true', function () {
    buildForm({ autoUpload: true, single: true, defaultThumbnail: true }, [
      { _id: 'file1', filename: 'photo.jpg', size: 1234, location: 4, thumbnailId: 'thumb1' },
    ]);

    var postedBody;
    $httpBackend
      .expectPOST('/api/file/presign/person', function (data) {
        postedBody = JSON.parse(data);
        return true;
      })
      .respond(200, { files: [{ id: 'file1', url: 'https://s3.example/file1' }] });

    $timeout.flush();
    $httpBackend.flush();

    expect(postedBody.files.length).toBe(1);
    expect(postedBody.files[0].id).toBe('file1');
    expect(postedBody.files[0].thumbnailId).toBeUndefined();
    expect(scope.fngJqUploadFileQueue[0].url).toBe('https://s3.example/file1');
    expect(scope.fngJqUploadFileQueue[0].thumbnailUrl).toContain('Iconoir_journal-page.svg');
  });

  it('includes thumbnailId in batched presign requests for S3 images when defaultThumbnail is not set', function () {
    buildForm({ autoUpload: true, single: true }, [
      { _id: 'file2', filename: 'photo.jpg', size: 1234, location: 4, thumbnailId: 'thumb2' },
    ]);

    var postedBody;
    $httpBackend
      .expectPOST('/api/file/presign/person', function (data) {
        postedBody = JSON.parse(data);
        return true;
      })
      .respond(200, {
        files: [{ id: 'file2', url: 'https://s3.example/file2', thumbnailUrl: 'https://s3.example/thumb2' }],
      });

    $timeout.flush();
    $httpBackend.flush();

    expect(postedBody.files.length).toBe(1);
    expect(postedBody.files[0].thumbnailId).toBe('thumb2');
    expect(scope.fngJqUploadFileQueue[0].thumbnailUrl).toBe('https://s3.example/thumb2');
  });

  it('keeps the default icon for MongoDB-stored images when defaultThumbnail is true', function () {
    buildForm({ autoUpload: true, single: true, defaultThumbnail: true }, [
      { _id: 'file3', filename: 'photo.jpg', size: 1234, location: 1 },
    ]);

    expect(scope.fngJqUploadFileQueue[0].url).toBe('/api/file/person/1/file3?fn=photo.jpg');
    expect(scope.fngJqUploadFileQueue[0].thumbnailUrl).toContain('Iconoir_journal-page.svg');
  });
});
