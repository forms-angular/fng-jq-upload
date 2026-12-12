(function () {
  'use strict';

  var app = angular.module('uploadModule', ['blueimp.fileupload']);

  // blueimp options for shrinking photos in the browser before they are uploaded (they are off by default).
  // - JPEG and PNG only: an animated GIF would lose its animation, and not every browser can save WebP / HEIC.
  // - photos up to 50MB are opened to be shrunk (blueimp's default is 10MB, above which it sends the original as it is).
  // - 2048px on the longest side is still sharp on any screen, and makes a typical phone photo well under 1MB.
  // - no orientation: browsers now turn the photo the right way up as they open it, and the old blueimp-load-image we
  //   use doesn't know that, so it would turn it again.  For the same reason the original's metadata (which includes
  //   its orientation, and where it was taken) is not copied to the shrunk photo.
  var IMAGE_RESIZE_OPTIONS = {
    disableImageResize: false,
    loadImageFileTypes: /^image\/(jpeg|png)$/,
    loadImageMaxFileSize: 50 * 1024 * 1024,
    imageMaxWidth: 2048,
    imageMaxHeight: 2048,
    imageQuality: 0.85,
    imageOrientation: false,
    disableImageMetaDataSave: true,
  };

  // the same wording as the server's message
  var tooLargeMessage = function (maxFileSize) {
    var units = 'byte';
    var value = maxFileSize;
    if (value % 1024 === 0) {
      value = value / 1024;
      units = 'kilobyte';
      if (value % 1024 === 0) {
        value = value / 1024;
        units = 'megabyte';
      }
    }
    if (value > 1) {
      units += 's';
    }
    return 'The file is too large.  The maximum permitted size is ' + value + ' ' + units + '.';
  };

  var getIdFromUrl = function (url) {
    var breakdown = /\/file\/(.+?)\/([0-9a-f]{24})/.exec(url || '');
    return breakdown ? breakdown[2] : undefined;
  };

  // Module-scope accumulator so every fng-jq-upload directive on the same page contributes to a single
  // batched presign request, regardless of where the directive is mounted in the scope tree.
  // Keyed by modelName; flushed on the next tick via $timeout(0).
  var presignBuckets = {};

  app
    .controller('FngUploadAdditFieldsCtrl', [
      '$scope',
      '$timeout',
      function ($scope, $timeout) {
        $scope.record = {};

        $scope.$watch(
          'record',
          function (newVal, oldVal) {
            if (newVal !== oldVal) {
              // setUpAdditFields() copying the stored values in is not a change (and when the directive is linked after
              // the record has loaded - in a lazily rendered tab, say - it happens after the form was set pristine)
              var stored = $scope.uploadForm.dataField()[$scope.file];
              var changed = !stored || Object.keys(newVal).some(function (key) {
                return !angular.equals(newVal[key], stored[key]);
              });
              if (changed) {
                $scope.uploadForm.formScope[$scope.uploadForm.formScope.topLevelFormName].$setDirty();
                angular.extend(stored, newVal);
              }
            }
          },
          true
        );

        function setUpAdditFields() {
          if ($scope.schema) {
            $scope.schema.forEach(function (field) {
              var objVal = $scope.uploadForm.dataField()[$scope.file];
              $scope.record[field.name] = objVal ? objVal[field.name] : undefined;
            });
          }
        }

        function doSetUp() {
          if (!$scope.formScope.newRecord) {
            var watchDeregister = $scope.formScope.$watch('phase', function (newVal) {
              if (newVal === 'ready') {
                setUpAdditFields();
                $scope.$on('fngCancel', function () {
                  setUpAdditFields();
                });
                watchDeregister();
              }
            });
          } else {
            $scope.record = {};
            // setUpWatch();
          }
        }

        $timeout(doSetUp);
      },
    ])
    .directive('fngUploadAdditFields', function () {
      return {
        link: function (scope, element, attrs) {
          scope.uploadForm = scope.$parent.$parent.$parent;
          scope.formScope = scope.uploadForm.formScope;
          scope.schema = scope.uploadForm.directiveOptions.additFields;
          scope.file = parseInt(attrs.file);
        },
        scope: {},
        controller: 'FngUploadAdditFieldsCtrl',
        template: '<form-input formstyle="inline" schema="schema" model="record" forceform="true"></form-input>',
      };
    })
    .controller('FngJqUploadCtrl', [
      '$scope',
      '$http',
      '$timeout',
      function ($scope, $http, $timeout) {
        $scope.loadingFiles = false;
        $scope.formScope = $scope.$parent;

        $scope.dataField = function (initialise) {
          var retVal;
          if ($scope.info.name.indexOf('.') === -1) {
            const model = $scope.options.model || 'record';
            const record = $scope.formScope[model];
            if (record) {
              retVal = record[$scope.info.name];
            }
            if (!retVal && initialise) {
              if (!record) {
                throw new Error(`Cannot initialise record. ${$scope.info.name} - record is not defined`);
              }
              retVal = record[$scope.info.name] = [];
            }
          } else if ($scope.options.subschema) {
            // not supporting $scope.options?.model here yet
            var modelBase = $scope.formScope.record;
            var compoundName = $scope.info.name;
            var root = $scope.options.subschemaroot;
            var lastPart = compoundName.slice(root.length + 1);

            retVal = modelBase;
            var rootParts = root.split('.');
            for (var i = 0, l = rootParts.length; i < l; i++) {
              retVal = retVal[rootParts[i]];
            }

            var index = $scope.options.index;
            if (index === undefined) {
              index = $scope.$parent.$index; // Works for use case where file obj sits in an array
            }
            if (index !== undefined) {
              if (!retVal[index]) {
                // when setUpAttachments() is called from $scope.$on('fngCancel'...), index can refer to an array
                // element that was added, and then cancelled before ever being saved, and therefore no longer exists.
                // in this case, there's nothing we can or should be doing, so should just...
                return;
              }
              if (!retVal[index][lastPart]) {
                retVal[index][lastPart] = [];
              }
              retVal = retVal[index][lastPart];
            } else {
              if ($scope.options.subkey) {
                var arrayIndex =
                  $scope.formScope['$_arrayOffset_' + root.replace(/\./g, '_') + '_' + $scope.options.subkeyno];
                if (arrayIndex != null && arrayIndex !== undefined && arrayIndex !== -1) {
                  retVal[arrayIndex][lastPart] = retVal[arrayIndex][lastPart] || [];
                  retVal = retVal[arrayIndex][lastPart];
                } else {
                  retVal = undefined;
                }
              } else {
                console.log('No support for this yet');
                //modelString += '[$index].' + lastPart;
                //idString = null;
                //nameString = compoundName.replace(/\./g, '-');
              }
            }
          } else {
            console.log('No support for this yet either');
          }
          return retVal;
        };

        function presignUrlIfNecessary(location, unsignedUrl) {
          // if we have a location and it's > 1, we assume that unsignedUrl will yield not the file itself, but rather a
          // pre-signed url which we could then use to request the file ourselves.  this allows the server to supply us with
          // a pre-signed download url (from Amazon, for example), enabling us to save on bandwidth by NOT requiring the
          // server to request the file from a 3rd-party storage service and then forwarding it onto us.
          if (location > 1) {
            return $http.get(unsignedUrl).then((response) => {
              if (response.status === 201) {
                const url = response.data.clientUrl;
                return url;
              } else {
                const msg = 'Unexpected response to getPresignedUrl (status' + response.status + ')';
                throw new Error(msg);
              }
            });
          } else {
            return Promise.resolve(unsignedUrl);
          }
        }

        function addAttachmentUrls(addTo, location, id, filename, thumbnailId) {
          const modelAndLocation = $scope.formScope.modelName + '/' + location;
          let url = '/api/file/' + modelAndLocation + '/' + id + '?fn=' + filename;
          presignUrlIfNecessary(location, url).then((possiblySignedUrl) => {
            addTo.url = possiblySignedUrl;
          });
          addTo.deleteUrl = url;
          if (thumbnailId) {
            addTo.deleteUrl += '&thumbnailId=' + thumbnailId;
          }
          addTo.deleteType = 'DELETE';
          addTo.thumbnailUrl = 'https://upload.wikimedia.org/wikipedia/commons/6/6c/Iconoir_journal-page.svg'; // the default thumbnail location - might change it below
          if (filename && !$scope.options.defaultThumbnail) {
            const lc = filename.toLowerCase();
            // this list of extensions from which thumbnails can be derived is also hard-coded in fng-jq-upload server
            // (see createThumbnailStreamIfNeeded())
            for (const extRequiringThumbnail of ['.gif', '.png', '.jpg', '.jpeg']) {
              if (lc.endsWith(extRequiringThumbnail)) {
                // historically (when files were always stored in MongoDB), we didn't store the thumbnailId.  instead, we stored
                // the id of the original image in the meta data of the thumbnail image, and looked it up like that using an entirely
                // separate end-point.  Now, we do store the thumbnail id, which means we can use the same end-point whether
                // it's the original or the thumbnail that is being requested
                if (thumbnailId) {
                  const url = '/api/file/' + modelAndLocation + '/' + thumbnailId;
                  presignUrlIfNecessary(location, url).then((possiblySignedUrl) => {
                    addTo.thumbnailUrl = possiblySignedUrl;
                  });
                } else {
                  addTo.thumbnailUrl = '/api/file/' + modelAndLocation + '/thumbnail/' + id;
                }
                break;
              }
            }
          }
        }

        function assignQueueToFormScope() {
          // also provide the form scope with a reference to the queue.  this will not be reliable for forms hosting
          // more than one fng-jq-upload directive, but in all other cases, will allow the form access
          // to (for example) the delete URL, which could be useful if they want to provide their own delete option
          $scope.formScope.fngJqUploadFileQueue = $scope.$$childHead.queue;
        }

        function isImageFilename(filename) {
          if (!filename) {
            return false;
          }
          const lc = filename.toLowerCase();
          for (const ext of ['.gif', '.png', '.jpg', '.jpeg']) {
            if (lc.endsWith(ext)) {
              return true;
            }
          }
          return false;
        }

        // Collect the queue entries that need a pre-signed URL, defer briefly so that sibling
        // fng-jq-upload directives on the same form get to register their attachments too, then ask
        // the server for them all in one round-trip per location.  Each form has many file fields
        // (referral file, photo, ID document, ...) and typically each holds 1 file, so without this
        // batching the page-load cost is dominated by N small requests.  $timeout(0) coalesces every
        // register-call made during the current digest into a single $http.post per model+location.
        function batchPresignAttachments(pending) {
          const modelName = $scope.formScope.modelName;
          if (!presignBuckets[modelName]) {
            presignBuckets[modelName] = { items: [], flushScheduled: false };
          }
          const bucket = presignBuckets[modelName];
          for (const item of pending) {
            bucket.items.push(item);
          }
          if (bucket.flushScheduled) {
            return;
          }
          bucket.flushScheduled = true;
          $timeout(function () {
            const items = bucket.items;
            bucket.items = [];
            bucket.flushScheduled = false;
            const byLocation = new Map();
            for (const item of items) {
              const group = byLocation.get(item.location) || [];
              group.push(item);
              byLocation.set(item.location, group);
            }
            byLocation.forEach((groupItems, location) => {
              const body = {
                files: groupItems.map((item) => ({
                  id: item.id,
                  location,
                  fn: item.filename,
                  thumbnailId: item.thumbnailId,
                })),
              };
              $http.post('/api/file/presign/' + modelName, body).then((response) => {
                const results = (response.data && response.data.files) || [];
                const byId = {};
                for (const r of results) {
                  byId[r.id] = r;
                }
                for (const item of groupItems) {
                  const result = byId[item.id];
                  if (!result) {
                    continue;
                  }
                  item.queueElement.url = result.url;
                  if (result.thumbnailUrl) {
                    item.queueElement.thumbnailUrl = result.thumbnailUrl;
                  }
                }
              });
            });
          }, 0);
        }

        function setUpAttachments() {
          if (!$scope.$$childHead) {
            return;
          }
          $scope.$$childHead.queue = [];
          const storedData = $scope.dataField();
          if (!storedData) {
            return;
          }
          const modelName = $scope.formScope.modelName;
          const pendingPresign = [];
          for (const storedElement of storedData) {
            // location did not exist in the original schema.  where no value has been saved, the file is assumed to have been
            // saved to MongoDB - which is represeted by a value of 1
            const location = storedElement.location === undefined ? 1 : storedElement.location;
            const storedName = storedElement.filename;
            const id = storedElement._id;
            const thumbnailId = storedElement.thumbnailId;
            const modelAndLocation = modelName + '/' + location;
            const baseUrl = '/api/file/' + modelAndLocation + '/' + id + '?fn=' + storedName;
            let deleteUrl = baseUrl;
            if (thumbnailId) {
              deleteUrl += '&thumbnailId=' + thumbnailId;
            }
            const queueElement = {
              name: storedName,
              size: storedElement.size,
              location,
              deleteUrl,
              deleteType: 'DELETE',
              thumbnailUrl: 'https://upload.wikimedia.org/wikipedia/commons/6/6c/Iconoir_journal-page.svg',
            };
            const wantThumbnail = !$scope.options.defaultThumbnail && isImageFilename(storedName);
            if (location > 1) {
              // remote storage - defer URL generation to the batched presign call below
              pendingPresign.push({
                queueElement,
                location,
                id,
                filename: storedName,
                thumbnailId: wantThumbnail ? thumbnailId : undefined,
              });
            } else {
              // file is stored in MongoDB - the URL is just the route, no presigning required
              queueElement.url = baseUrl;
              if (wantThumbnail) {
                // for MongoDB-stored images we have a dedicated route that streams the thumbnail
                queueElement.thumbnailUrl = thumbnailId
                  ? '/api/file/' + modelAndLocation + '/' + thumbnailId
                  : '/api/file/' + modelAndLocation + '/thumbnail/' + id;
              }
            }
            if (!$scope.$$childHead.queue) {
              $scope.$$childHead.queue = []; // shouldn't happen, but have seen in Sentry
            }
            $scope.$$childHead.queue.push(queueElement);
          }
          if (pendingPresign.length > 0) {
            batchPresignAttachments(pendingPresign);
          }
          assignQueueToFormScope();
        }

        // this function is assigned to a property of the scope so any directive making use of this controller
        // can call it itself in situations where the watch on formScope.watch will not do
        $scope.initialiseJqUpload = function () {
          setUpAttachments();
          $scope.$on('fngCancel', function () {
            setUpAttachments();
          });
        };

        if (!$scope.formScope.newRecord) {
          var watchDeregister = $scope.formScope.$watch('phase', function (newVal) {
            if (newVal === 'ready') {
              $scope.initialiseJqUpload();
              watchDeregister();
            }
          });
        }

        $scope.$on('jqUpload:reinitialise', function () {
          // don't call setUpAttachments() directly from here - we call $scope.initialiseJqUpload so that
          // directives other than fngJqUploadForm that use this controller can assign an alternative function to
          // $scope.initialiseJqUpload if they require additional logic to be executed when reinitialising
          $scope.initialiseJqUpload();
        });

        // Shrink photos in the browser before uploading them, and refuse anything that is still over the server's limit
        // straight away (rather than uploading it only for the server to reject it).  The directives using this
        // controller set directiveOptions.url in their link functions, which run after this, so wait for it.
        // A field can opt out of the resizing with fngJqUploadForm: { noImageResize: true }.
        var limitsWatchDeregister = $scope.$watch('directiveOptions.url', function (url) {
          if (!url) {
            return;
          }
          limitsWatchDeregister();
          if (!($scope.options && $scope.options.noImageResize)) {
            // blueimp only notices a change of options when directiveOptions is replaced
            $scope.directiveOptions = angular.extend({}, $scope.directiveOptions, IMAGE_RESIZE_OPTIONS);
          }
          var limitsUrl = url.replace('/file/upload/', '/file/limits/');
          if (limitsUrl === url) {
            return;
          }
          $http.get(limitsUrl).then(
            function (response) {
              var maxFileSize = response.data && response.data.maxFileSize;
              if (maxFileSize > 0) {
                // blueimp only notices a change of options when directiveOptions is replaced
                $scope.directiveOptions = angular.extend({}, $scope.directiveOptions, {
                  maxFileSize: maxFileSize,
                  messages: angular.extend({}, $scope.directiveOptions.messages, {
                    maxFileSize: tooLargeMessage(maxFileSize),
                  }),
                });
              }
            },
            function () {
              // the server will still enforce its limit
            }
          );
        });

        // a file refused before uploading (see above) - show why, and clear it so another can be chosen
        $scope.$on('fileuploadprocessfail', function (event, data) {
          var file = data.files && data.files[data.index || 0];
          if (file && file.error) {
            $scope.uploadError = file.error;
            // blueimp is about to swap the queue's copy of the file for the processed one, so wait for that
            $timeout(function () {
              var jqScope = $scope.$$childHead;
              if (jqScope && jqScope.queue) {
                jqScope.queue = jqScope.queue.filter(function (f) {
                  return !f.error;
                });
              }
            });
          }
        });

        // clear any earlier error as soon as files are chosen ('fileuploadstart' would be too late, as it comes after
        // one of several files chosen together has been refused - see 'fileuploadprocessfail' above)
        $scope.$on('fileuploadadd', function () {
          delete $scope.uploadError;
        });

        // if the user clicks on the 'Cancel' button at the top of the page while an upload is in progress, cancel it.
        // failing to do this will not only result in wasted storage, but if the user (without switching to another page /
        // record first) then uploads another file, the data field array will end up containing more than 1 element (when -
        // except when multi is true - it should only ever contain one)
        $scope.$on('fngCancel', () => {
          const jqScope = $scope.$$childHead;
          if (!jqScope) {
            return;
          }
          if (typeof jqScope.active === 'function' && jqScope.active() && typeof jqScope.cancel === 'function') {
            jqScope.cancel();
          }
        });

        $scope.$on('fileuploadfail', function (event, data) {
          // clear out the failed queue item so another upload can be attempted
          $scope.$$childHead.queue.pop();
          let error;
          if (data.xhr) {
            const xhr = data.xhr();
            let response;
            try {
              response = JSON.parse(xhr.responseText);
              error = response.error || response.message || response;
            } catch (e) {
              error = xhr.responseText;
            }
          }
          if (!error) {
            error = data.errorThrown || 'an unexpected error occurred';
          }
          // 'abort' is what we'll receive if the user clicks on our red Cancel button while the upload is in progress
          // (you'd probably need to introduce a fake server-side delay to reproduce that, otherwise the cancel button
          // isn't visible for long enough to click on)
          if (error !== 'abort') {
            $scope.uploadError = error;
          }
          if (error.includes('ENOTFOUND')) {
            error = 'Failed to connect to storage service to upload file.  Have you gone offline?';
          }
        });

        $scope.$on('fileuploaddone', function (event, data) {
          const field = $scope.dataField(true);
          const fileDetails = data.result.files[0];
          const _id = fileDetails.id;
          const filename = fileDetails.name;
          const location = fileDetails.location;
          const thumbnailId = fileDetails.thumbnailId;
          field.push({
            _id,
            filename,
            size: fileDetails.size,
            location,
            thumbnailId,
          });
          // at the point of fileuploaddone being fired, the last item in $scope.$$childHead.queue will have already been
          // populated with the details of the file provided by the server.  we just need to decorate this now with the
          // urls for downloading, deleting and retrieving a thumbnail for this item as setUpAttachments() isn't
          // called again here
          const queue = $scope.$$childHead.queue;
          addAttachmentUrls(queue[queue.length - 1], location, _id, filename, thumbnailId);
          $scope.ngModel.$setDirty();
          assignQueueToFormScope();
        });
      },
    ])
    .directive('fngJqUploadForm', [
      'PluginHelperService',
      '$rootScope',
      function (PluginHelperService, $rootScope) {
        return {
          link: function (scope, element, attrs, ngModel) {
            angular.extend(
              scope,
              PluginHelperService.extractFromAttr(attrs, 'fngJqUploadForm', scope.formScope, {
                setUpDynamicLabelFunc: true,
              })
            );
            // If the field's label includes @@ @@ tags (to denote pseudonyms), the setUpDynamicLabelFunc option that we have just passed
            // to extractFromAttr() will have caused a label() function to have been set up on the passed scope.  This will be called from
            // our template, but to be accessible from there, needs to be migrated to scope.
            // This dynamic label function is only required because our template uses {{ }} notation for our field's label, so the {{ }}
            // notation that fng's PluginHelperService will use by default to deal with dynamic pseudonym replacements won't work here.
            scope.label = scope.formScope.label;
            // Pick up options from the mongoose schema
            scope.passedParams = scope.formScope[attrs.schema];
            angular.extend(scope.options, scope.passedParams.fngJqUploadForm);
            if (scope.options.additFields) {
              scope.directiveOptions.additFields = JSON.parse(scope.options.additFields);
            }
            scope.directiveOptions.url =
              '/api/file/upload/' + scope.formScope.modelName + '/' + encodeURIComponent(scope.info.name);
            scope.directiveOptions.autoUpload = scope.directiveOptions.autoupload;
            // blueimp's default drop zone is the whole document, so when a form has several of these fields (one
            // per row of an array, say) a file dropped anywhere on the page would be uploaded by every one of them,
            // and each would save its own copy.  Only take files dropped on this field.
            scope.directiveOptions.dropZone = element;
            if (scope.passedParams.readonly) {
              scope.isDisabled = true;
            } else {
              scope.isDisabled =
                typeof $rootScope.isSecurelyDisabled === 'function'
                  ? $rootScope.isSecurelyDisabled(scope.info.id)
                  : false;
            }
            scope.name = scope.passedParams.name;
            scope.ngModel = ngModel;
          },
          restrict: 'E',
          require: '?ngModel',
          templateUrl: 'templates/fileform.html',
          scope: {},
          controller: 'FngJqUploadCtrl',
        };
      },
    ])
    .controller('FileDestroyController', [
      '$scope',
      '$http',
      function ($scope, $http) {
        var file = $scope.file,
          state;

        $scope.uploadScope = $scope.$parent.$parent.$parent;

        var removeFromRecord = function (file) {
          // a file that is cancelled before (or after failing) its upload has no deleteUrl, and nothing in the record
          var id = getIdFromUrl(file.deleteUrl);
          if (id) {
            var array = $scope.uploadScope.dataField();
            for (var i = array.length - 1; i >= 0; i--) {
              if (array[i]._id === id) {
                array.splice(i, 1);
              }
            }
            $scope.ngModel.$setDirty();
          }
          $scope.clear(file);
        };

        if (file.deleteUrl) {
          file.$state = function () {
            return state;
          };
          file.$destroy = function ($event) {
            if (!$event || !$event.target.className.includes('ng-hide')) {
              const scope = $scope.$parent.$parent;
              scope.mouseIn = 0;
              state = 'pending';
              return $http({ url: file.deleteUrl, method: file.deleteType })
                .then(() => {
                  state = 'resolved';
                  removeFromRecord(file);
                })
                .catch((res) => {
                  state = 'rejected';
                  const err = res.data || res;
                  const errMsg = typeof err === 'string' ? err : err.message || JSON.stringify(err);
                  if (res.status === 403) {
                    // if they don't have permission to delete the file, we should leave it where it is, and display
                    // the error message alongside
                    file.error = errMsg;
                  } else {
                    // for any other type of error, we will assume the file no longer exists in storage.  in this case, the
                    // pointer to it in the mongo document is no longer relevant, and should be removed.  this provides users
                    // with a way to tidy-up orphaned records.  if we've removed the queue item, the place where the error
                    // message would most obviously go will no longer exist, so we'll use the uploadError scope variable
                    // to show it outside of the ng-repeat
                    removeFromRecord(file);
                    scope.$parent.uploadError = errMsg;
                  }
                });
            }
          };
        } else if (!file.$cancel && !file._index) {
          file.$cancel = function () {
            removeFromRecord(file);
          };
        }
      },
    ]);
})();

angular.module('uploadModule').run(['$templateCache', function($templateCache) {
  'use strict';

  $templateCache.put('templates/fileform.html',
    "<div class=\"form-group control-group\" id=cg_f_{{info.name}} {{info.add}}><label for=f_{{info.name}} id={{info.name}}-label class=\"col-sm-3 control-label\">{{label ? label() : (info.label || (info.name | titleCase))}}</label><div class=\"bs3-input col-sm-9 row-fluid\"><div class=\"col-xs-12 span12 fileupload-form\"><div class=fileupload method=POST enctype=multipart/form-data data-ng-app=demo data-file-upload=directiveOptions data-ng-class=\"{'fileupload-processing': processing() || loadingFiles}\"><div class=controls><div class=\"row fileupload-buttonbar\"><div class=\"col-md-12 span7\" style=\"min-height: 60px;\"><div data-ng-show=\"directiveOptions.single && queue.length === 0\" class=pull-left><span class=\"btn btn-success fileinput-button\" ng-class=\"{disabled: isDisabled}\"><i class=\"glyphicon glyphicon-plus icon icon-plus\"></i> <span>Upload {{label ? label() : (info.label || (info.name | titleCase))}}</span> <input type=file name=files ng-disabled=isDisabled placeholder=\"Upload {{ label ? label() : (info.label || (info.name | titleCase))}}\"></span></div><div data-ng-show=directiveOptions.single class=pull-left><div class=preview ng-show=!!queue[0].thumbnailUrl><a data-ng-href={{queue[0].url}} title={{queue[0].name}} download={{queue[0].name}} target=_blank data-gallery ng-mouseover=\"mouseIn=1\" ng-mouseout=\"mouseIn=0\"><img data-ng-src={{queue[0].thumbnailUrl}} alt=\"\" width=\"{{ options.width || 80 }}\" height=\"{{ options.height || 60 }}\"></a></div></div><div data-ng-show=\"directiveOptions.single && !active()\" class=\"pull-left file-delete-div\"><button ng-show=\"mouseIn && !isDisabled\" class=\"file-delete overlay-btn\" aria-label=Delete ng-mouseover=\"mouseIn=1\" data-ng-click=queue[0].$destroy($event) title=\"Delete File\"><i class=\"glyphicon glyphicon-trash icon icon-trash\"></i></button> <span class=\"error text-danger single-delete-err\" data-ng-show=queue[0].error>{{ queue[0].error }}</span></div><span data-ng-hide=directiveOptions.single><span class=\"btn btn-success fileinput-button\" ng-class=\"{disabled: isDisabled}\"><i class=\"glyphicon glyphicon-plus icon icon-plus\"></i> <span>Add files...</span> <input type=file name=files multiple ng-disabled=isDisabled placeholder=\"Upload {{info.label || (info.name | titleCase)}}\"> </span></span><button type=button data-ng-hide=directiveOptions.autoupload class=\"btn btn-primary start\" data-ng-click=submit()><i class=\"glyphicon glyphicon-upload icon icon-upload\"></i> <span>Start upload</span></button> <button data-ng-show=active() type=button class=\"btn btn-warning cancel\" data-ng-click=cancel()><i class=\"glyphicon glyphicon-ban icon-circle icon-ban-circle\"></i> <span>Cancel upload</span></button><div data-ng-show=uploadError style=\"padding-top: 5px;\"><span class=\"error text-danger\">{{ uploadError }}</span></div><span class=fileupload-process></span></div><div class=\"col-md-5 span5 fade\" data-ng-class=\"{in: active()}\"><div class=\"progress progress-striped active\" data-file-upload-progress=progress()><div class=\"progress-bar progress-bar-success\" data-ng-style=\"{width: num + '%'}\"></div></div><div class=progress-extended>&nbsp;</div></div></div><table data-ng-hide=directiveOptions.single class=\"table table-striped files ng-cloak\"><tr data-ng-repeat=\"file in queue\"><td data-ng-switch data-on=!!file.thumbnailUrl><div class=preview data-ng-switch-when=true><a data-ng-href={{file.url}} title={{file.name}} download={{file.name}} target=_blank data-gallery><img data-ng-src={{file.thumbnailUrl}} alt=\"\" width=80 height=60></a></div><div class=preview data-ng-switch-default data-file-upload-preview=file></div></td><td><p class=name data-ng-switch data-on=!!file.url><span data-ng-switch-when=true data-ng-switch data-on=!!file.thumbnailUrl><a data-ng-switch-when=true data-ng-href={{file.url}} title={{file.name}} download={{file.name}} target=_blank data-gallery>{{file.name}}</a> <a data-ng-switch-default data-ng-href={{file.url}} title={{file.name}} download={{file.name}}>{{file.name}}</a> </span><span data-ng-switch-default>{{file.name}}</span></p><span class=\"error text-danger\" data-ng-show=file.error>{{ file.error }}</span></td><td><p class=size>{{file.size | formatFileSize}}</p><div class=\"progress progress-striped active fade\" data-ng-class=\"{pending: 'in'}[file.$state()]\" data-file-upload-progress=file.$progress()><div class=\"progress-bar progress-bar-success\" data-ng-style=\"{width: num + '%'}\"></div></div></td><td ng-show=directiveOptions.additFields><fng-upload-addit-fields file={{$index}}></fng-upload-addit-fields></td><td><button type=button class=\"btn btn-primary start\" data-ng-click=file.$submit() data-ng-hide=\"!file.$submit || directiveOptions.autoupload\" data-ng-disabled=\"file.$state() == 'pending' || file.$state() == 'rejected'\"><i class=\"glyphicon glyphicon-upload icon icon-upload\"></i> <span>Start</span></button> <button type=button class=\"btn btn-warning cancel\" data-ng-click=file.$cancel() data-ng-hide=!file.$cancel><i class=\"glyphicon glyphicon-ban-circle icon icon-ban-circle\"></i> <span>Cancel</span></button> <button type=button class=\"btn btn-danger destroy\" data-ng-click=file.$destroy() data-ng-hide=\"!file.$destroy || isDisabled\" data-ng-controller=FileDestroyController><i class=\"glyphicon glyphicon-trash icon icon-trash\"></i> <span>Delete</span></button></td></tr></table></div></div></div></div></div>"
  );

}]);
