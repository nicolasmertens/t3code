"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { withDangerousMod, withXcodeProject } = require("expo/config-plugins");

const TARGET_NAME = "BrowneResearchAction";
const EXTENSION_POINT_IDENTIFIER = "com.apple.ui-services";
const EMBED_GROUP_NAME = "Embed Foundation Extensions";
const DEPLOYMENT_TARGET = "18.0";

const SWIFT_FILES = ["ResearchActionViewController.swift", "ResearchKeychainStore.swift"];

const ASSET_CATALOG_CONTENTS =
  JSON.stringify({ info: { author: "xcode", version: 1 } }, null, 2) + "\n";

const APP_ICON_SET_CONTENTS =
  JSON.stringify(
    {
      images: [
        {
          filename: "AppIcon.png",
          idiom: "universal",
          platform: "ios",
          size: "1024x1024",
        },
      ],
      info: {
        author: "xcode",
        version: 1,
      },
    },
    null,
    2,
  ) + "\n";

function stripComments(section) {
  return Object.fromEntries(
    Object.entries(section ?? {}).filter(([key]) => !key.endsWith("_comment")),
  );
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function ensureStringArrayEntitlement(entitlements, key, value) {
  const current = entitlements[key] ?? [];
  if (!Array.isArray(current)) {
    throw new Error(`withResearchActionExtension: expected array entitlement for ${key}.`);
  }
  if (!current.includes(value)) {
    current.push(value);
  }
  entitlements[key] = current;
}

function buildEntitlementsPlist({ appGroupId, keychainAccessGroup }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${escapeXml(appGroupId)}</string>
  </array>
  <key>keychain-access-groups</key>
  <array>
    <string>${escapeXml(keychainAccessGroup)}</string>
  </array>
</dict>
</plist>
`;
}

function buildInfoPlist({ displayName, keychainAccessGroup }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>$(DEVELOPMENT_LANGUAGE)</string>
  <key>CFBundleDisplayName</key>
  <string>${escapeXml(displayName)}</string>
  <key>CFBundleExecutable</key>
  <string>$(EXECUTABLE_NAME)</string>
  <key>CFBundleIdentifier</key>
  <string>$(PRODUCT_BUNDLE_IDENTIFIER)</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$(PRODUCT_NAME)</string>
  <key>CFBundlePackageType</key>
  <string>XPC!</string>
  <key>CFBundleShortVersionString</key>
  <string>$(MARKETING_VERSION)</string>
  <key>CFBundleVersion</key>
  <string>$(CURRENT_PROJECT_VERSION)</string>
  <key>BrowneKeychainAccessGroup</key>
  <string>${escapeXml(keychainAccessGroup)}</string>
  <key>NSAppTransportSecurity</key>
  <dict>
    <key>NSAllowsArbitraryLoads</key>
    <true/>
  </dict>
  <key>NSLocalNetworkUsageDescription</key>
  <string>Allow Browne to send shared links to your Browne server on your local network or tailnet.</string>
  <key>NSExtension</key>
  <dict>
    <key>NSExtensionAttributes</key>
    <dict>
      <key>NSExtensionActionWantsFullScreenPresentation</key>
      <false/>
      <key>NSExtensionActivationRule</key>
      <dict>
        <key>NSExtensionActivationSupportsText</key>
        <true/>
        <key>NSExtensionActivationSupportsWebPageWithMaxCount</key>
        <integer>1</integer>
        <key>NSExtensionActivationSupportsWebURLWithMaxCount</key>
        <integer>1</integer>
      </dict>
    </dict>
    <key>NSExtensionPointIdentifier</key>
    <string>${EXTENSION_POINT_IDENTIFIER}</string>
    <key>NSExtensionPrincipalClass</key>
    <string>$(PRODUCT_MODULE_NAME).ResearchActionViewController</string>
  </dict>
</dict>
</plist>
`;
}

function withExtensionConfig(
  config,
  { extensionBundleIdentifier, appGroupId, keychainAccessGroup },
) {
  if (!config.ios) {
    throw new Error("withResearchActionExtension: config.ios is missing.");
  }

  const existingExtensions = config.extra?.eas?.build?.experimental?.ios?.appExtensions ?? [];
  const nextExtension = {
    targetName: TARGET_NAME,
    bundleIdentifier: extensionBundleIdentifier,
    entitlements: {
      "com.apple.security.application-groups": [appGroupId],
      "keychain-access-groups": [keychainAccessGroup],
    },
  };
  const existingIndex = existingExtensions.findIndex((ext) => ext.targetName === TARGET_NAME);
  const nextExtensions =
    existingIndex >= 0
      ? existingExtensions.map((ext, index) => (index === existingIndex ? nextExtension : ext))
      : [...existingExtensions, nextExtension];

  config.extra = {
    ...config.extra,
    eas: {
      ...config.extra?.eas,
      build: {
        ...config.extra?.eas?.build,
        experimental: {
          ...config.extra?.eas?.build?.experimental,
          ios: {
            ...config.extra?.eas?.build?.experimental?.ios,
            appExtensions: nextExtensions,
          },
        },
      },
    },
  };

  config.ios.entitlements = {
    ...config.ios.entitlements,
  };
  ensureStringArrayEntitlement(
    config.ios.entitlements,
    "com.apple.security.application-groups",
    appGroupId,
  );
  ensureStringArrayEntitlement(
    config.ios.entitlements,
    "keychain-access-groups",
    keychainAccessGroup,
  );

  return config;
}

function withResearchActionFiles(config, { displayName, appGroupId, keychainAccessGroup }) {
  return withDangerousMod(config, [
    "ios",
    (cfg) => {
      const targetDir = path.join(cfg.modRequest.platformProjectRoot, TARGET_NAME);
      const assetCatalogDir = path.join(targetDir, "Assets.xcassets");
      const iconSetDir = path.join(assetCatalogDir, "AppIcon.appiconset");
      fs.mkdirSync(iconSetDir, { recursive: true });

      const templateDir = path.join(__dirname, "research-action");
      for (const fileName of SWIFT_FILES) {
        fs.copyFileSync(path.join(templateDir, fileName), path.join(targetDir, fileName));
      }

      const projectIconPath = path.join(
        cfg.modRequest.projectRoot,
        "assets",
        "research-action",
        "AppIcon.png",
      );
      const fallbackIconPath = path.join(
        __dirname,
        "..",
        "assets",
        "research-action",
        "AppIcon.png",
      );
      const iconSourcePath = fs.existsSync(projectIconPath) ? projectIconPath : fallbackIconPath;
      if (!fs.existsSync(iconSourcePath)) {
        throw new Error(`withResearchActionExtension: AppIcon.png not found at ${iconSourcePath}.`);
      }

      fs.writeFileSync(path.join(assetCatalogDir, "Contents.json"), ASSET_CATALOG_CONTENTS);
      fs.writeFileSync(path.join(iconSetDir, "Contents.json"), APP_ICON_SET_CONTENTS);
      fs.copyFileSync(iconSourcePath, path.join(iconSetDir, "AppIcon.png"));

      fs.writeFileSync(
        path.join(targetDir, `${TARGET_NAME}.entitlements`),
        buildEntitlementsPlist({ appGroupId, keychainAccessGroup }),
      );
      fs.writeFileSync(
        path.join(targetDir, "Info.plist"),
        buildInfoPlist({ displayName, keychainAccessGroup }),
      );
      return cfg;
    },
  ]);
}

function findTargetEntry(xcodeProject, targetName) {
  const nativeTargets = stripComments(xcodeProject.pbxNativeTargetSection());
  for (const [uuid, value] of Object.entries(nativeTargets)) {
    const rawName = String(value?.name ?? "").replaceAll('"', "");
    if (rawName === targetName) {
      return { uuid, target: value };
    }
  }
  return null;
}

function readBundleIdentifierFromTarget(xcodeProject, target) {
  const lists = stripComments(xcodeProject.pbxXCConfigurationList());
  const configs = stripComments(xcodeProject.pbxXCBuildConfigurationSection());
  const list = lists[target.buildConfigurationList];
  const firstRef = list?.buildConfigurations?.[0]?.value;
  const rawBundleId = configs[firstRef]?.buildSettings?.PRODUCT_BUNDLE_IDENTIFIER;
  return typeof rawBundleId === "string" ? rawBundleId.replaceAll('"', "") : null;
}

function addUniqueFileReference(xcodeProject, { path: filePath, lastKnownFileType }) {
  const uuid = xcodeProject.generateUuid();
  const fileReferences = xcodeProject.pbxFileReferenceSection();
  fileReferences[uuid] = {
    isa: "PBXFileReference",
    lastKnownFileType,
    path: filePath,
    sourceTree: '"<group>"',
  };
  fileReferences[`${uuid}_comment`] = filePath;
  return { uuid, path: filePath };
}

function addBuildFileToPhase(xcodeProject, phase, { fileRefUuid, fileName, groupComment }) {
  const buildFileUuid = xcodeProject.generateUuid();
  const buildFiles = xcodeProject.pbxBuildFileSection();
  const comment = `${fileName} in ${groupComment}`;
  buildFiles[buildFileUuid] = {
    isa: "PBXBuildFile",
    fileRef: fileRefUuid,
    fileRef_comment: fileName,
  };
  buildFiles[`${buildFileUuid}_comment`] = comment;
  phase.files.push({
    value: buildFileUuid,
    comment,
  });
}

function findBuildPhaseOnTarget(xcodeProject, phaseType, targetUuid, nameOrComment) {
  const objects = xcodeProject.hash.project.objects;
  const section = stripComments(objects[phaseType]);
  const target = xcodeProject.pbxNativeTargetSection()[targetUuid];
  for (const ref of target?.buildPhases ?? []) {
    const phase = section[ref.value];
    if (!phase) continue;
    if (!nameOrComment) return phase;
    const phaseName = String(phase.name ?? "").replaceAll('"', "");
    if (ref.comment === nameOrComment || phaseName === nameOrComment) {
      return phase;
    }
  }
  return null;
}

function hasTargetDependency(xcodeProject, mainTargetUuid, dependencyTargetUuid) {
  const objects = xcodeProject.hash.project.objects;
  const mainTarget = xcodeProject.pbxNativeTargetSection()[mainTargetUuid];
  const deps = stripComments(objects.PBXTargetDependency);
  const proxies = stripComments(objects.PBXContainerItemProxy);
  for (const ref of mainTarget?.dependencies ?? []) {
    const dep = deps[ref.value];
    if (!dep) continue;
    if (dep.target === dependencyTargetUuid) return true;
    const proxy = proxies[dep.targetProxy];
    if (proxy && proxy.remoteGlobalIDString === dependencyTargetUuid) return true;
  }
  return false;
}

function withResearchActionXcodeProject(
  config,
  { extensionBundleIdentifier, displayName, appleTeamId },
) {
  return withXcodeProject(config, (cfg) => {
    const xcodeProject = cfg.modResults;
    const existingTarget = findTargetEntry(xcodeProject, TARGET_NAME);
    if (existingTarget) {
      const existingBundleId = readBundleIdentifierFromTarget(xcodeProject, existingTarget.target);
      if (existingBundleId && existingBundleId !== extensionBundleIdentifier) {
        throw new Error(
          `withResearchActionExtension: target ${TARGET_NAME} exists with bundle ID ${existingBundleId} (expected ${extensionBundleIdentifier}).`,
        );
      }
      return cfg;
    }

    const currentProjectVersion = cfg.ios?.buildNumber ?? "1";
    const marketingVersion = cfg.version ?? "1.0";
    const commonSettings = {
      APPLICATION_EXTENSION_API_ONLY: "YES",
      ASSETCATALOG_COMPILER_APPICON_NAME: "AppIcon",
      ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS: "YES",
      CLANG_ANALYZER_NONNULL: "YES",
      CLANG_ANALYZER_NUMBER_OBJECT_CONVERSION: "YES_AGGRESSIVE",
      CODE_SIGN_ENTITLEMENTS: `"${TARGET_NAME}/${TARGET_NAME}.entitlements"`,
      CODE_SIGN_STYLE: "Automatic",
      CURRENT_PROJECT_VERSION: `"${currentProjectVersion}"`,
      ...(appleTeamId ? { DEVELOPMENT_TEAM: appleTeamId } : {}),
      ENABLE_USER_SCRIPT_SANDBOXING: "YES",
      GENERATE_INFOPLIST_FILE: "NO",
      INFOPLIST_FILE: `"${TARGET_NAME}/Info.plist"`,
      INFOPLIST_KEY_CFBundleDisplayName: `"${displayName}"`,
      INFOPLIST_KEY_NSHumanReadableCopyright: '""',
      IPHONEOS_DEPLOYMENT_TARGET: `"${DEPLOYMENT_TARGET}"`,
      LD_RUNPATH_SEARCH_PATHS: [
        '"$(inherited)"',
        '"@executable_path/Frameworks"',
        '"@executable_path/../../Frameworks"',
      ],
      LOCALIZATION_PREFERS_STRING_CATALOGS: "YES",
      MARKETING_VERSION: `"${marketingVersion}"`,
      MTL_FAST_MATH: "YES",
      PRODUCT_BUNDLE_IDENTIFIER: `"${extensionBundleIdentifier}"`,
      PRODUCT_NAME: '"$(TARGET_NAME)"',
      SKIP_INSTALL: "YES",
      SWIFT_EMIT_LOC_STRINGS: "YES",
      SWIFT_VERSION: "5.0",
      TARGETED_DEVICE_FAMILY: '"1,2"',
    };

    const xcConfigurationList = xcodeProject.addXCConfigurationList(
      [
        {
          name: "Debug",
          isa: "XCBuildConfiguration",
          buildSettings: {
            ...commonSettings,
            DEBUG_INFORMATION_FORMAT: "dwarf",
            MTL_ENABLE_DEBUG_INFO: "INCLUDE_SOURCE",
            SWIFT_ACTIVE_COMPILATION_CONDITIONS: '"DEBUG $(inherited)"',
            SWIFT_OPTIMIZATION_LEVEL: '"-Onone"',
          },
        },
        {
          name: "Release",
          isa: "XCBuildConfiguration",
          buildSettings: {
            ...commonSettings,
            COPY_PHASE_STRIP: "NO",
            DEBUG_INFORMATION_FORMAT: '"dwarf-with-dsym"',
            SWIFT_COMPILATION_MODE: "wholemodule",
          },
        },
      ],
      "Release",
      `Build configuration list for PBXNativeTarget "${TARGET_NAME}"`,
    );

    const productFile = xcodeProject.addProductFile(TARGET_NAME, {
      basename: `${TARGET_NAME}.appex`,
      group: EMBED_GROUP_NAME,
      explicitFileType: "wrapper.app-extension",
      settings: {
        ATTRIBUTES: ["RemoveHeadersOnCopy"],
      },
      includeInIndex: 0,
      path: `${TARGET_NAME}.appex`,
      sourceTree: "BUILT_PRODUCTS_DIR",
    });

    const targetUuid = xcodeProject.generateUuid();
    const target = {
      uuid: targetUuid,
      pbxNativeTarget: {
        isa: "PBXNativeTarget",
        name: TARGET_NAME,
        productName: TARGET_NAME,
        productReference: productFile.fileRef,
        productType: '"com.apple.product-type.app-extension"',
        buildConfigurationList: xcConfigurationList.uuid,
        buildPhases: [],
        buildRules: [],
        dependencies: [],
      },
    };
    xcodeProject.addToPbxNativeTargetSection(target);
    xcodeProject.addToPbxProjectSection(target);

    const projectUuid = xcodeProject.getFirstProject().uuid;
    const projectSection = xcodeProject.pbxProjectSection()[projectUuid];
    if (!projectSection.attributes.TargetAttributes) {
      projectSection.attributes.TargetAttributes = {};
    }
    projectSection.attributes.TargetAttributes[targetUuid] = {
      LastSwiftMigration: 1250,
      ProvisioningStyle: "Automatic",
      CreatedOnToolsVersion: "15.1",
      ...(appleTeamId ? { DevelopmentTeam: appleTeamId } : {}),
    };

    const objects = xcodeProject.hash.project.objects;
    objects.PBXTargetDependency = objects.PBXTargetDependency || {};
    objects.PBXContainerItemProxy = objects.PBXContainerItemProxy || {};
    const mainTargetUuid = xcodeProject.getFirstTarget().uuid;
    if (!hasTargetDependency(xcodeProject, mainTargetUuid, targetUuid)) {
      xcodeProject.addTargetDependency(mainTargetUuid, [targetUuid]);
    }

    // Create isolated PBXFileReferences so Xcode 27.2 never shares Info.plist or Assets.xcassets across targets.
    const swiftRefs = SWIFT_FILES.map((fileName) =>
      addUniqueFileReference(xcodeProject, {
        path: fileName,
        lastKnownFileType: "sourcecode.swift",
      }),
    );
    const infoPlistRef = addUniqueFileReference(xcodeProject, {
      path: "Info.plist",
      lastKnownFileType: "text.plist.xml",
    });
    const entitlementsRef = addUniqueFileReference(xcodeProject, {
      path: `${TARGET_NAME}.entitlements`,
      lastKnownFileType: "text.plist.entitlements",
    });
    const assetsRef = addUniqueFileReference(xcodeProject, {
      path: "Assets.xcassets",
      lastKnownFileType: "folder.assetcatalog",
    });

    const pbxGroupUuid = xcodeProject.generateUuid();
    const groups = objects.PBXGroup;
    groups[pbxGroupUuid] = {
      isa: "PBXGroup",
      children: [
        ...swiftRefs.map((ref) => ({ value: ref.uuid, comment: ref.path })),
        { value: infoPlistRef.uuid, comment: infoPlistRef.path },
        { value: entitlementsRef.uuid, comment: entitlementsRef.path },
        { value: assetsRef.uuid, comment: assetsRef.path },
      ],
      name: TARGET_NAME,
      path: TARGET_NAME,
      sourceTree: '"<group>"',
    };
    groups[`${pbxGroupUuid}_comment`] = TARGET_NAME;
    for (const key of Object.keys(groups)) {
      if (key.endsWith("_comment")) continue;
      if (!groups[key].name && !groups[key].path) {
        xcodeProject.addToPbxGroup(pbxGroupUuid, key);
      }
    }

    const folderType = "app_extension";
    const buildPath = '""';
    xcodeProject.addBuildPhase(
      [],
      "PBXSourcesBuildPhase",
      "Sources",
      targetUuid,
      folderType,
      buildPath,
    );
    const sourcesPhase = findBuildPhaseOnTarget(xcodeProject, "PBXSourcesBuildPhase", targetUuid);
    for (const ref of swiftRefs) {
      addBuildFileToPhase(xcodeProject, sourcesPhase, {
        fileRefUuid: ref.uuid,
        fileName: ref.path,
        groupComment: "Sources",
      });
    }

    xcodeProject.addBuildPhase(
      [],
      "PBXFrameworksBuildPhase",
      "Frameworks",
      targetUuid,
      folderType,
      buildPath,
    );

    xcodeProject.addBuildPhase(
      [],
      "PBXResourcesBuildPhase",
      "Resources",
      targetUuid,
      folderType,
      buildPath,
    );
    const resourcesPhase = findBuildPhaseOnTarget(
      xcodeProject,
      "PBXResourcesBuildPhase",
      targetUuid,
    );
    addBuildFileToPhase(xcodeProject, resourcesPhase, {
      fileRefUuid: assetsRef.uuid,
      fileName: assetsRef.path,
      groupComment: "Resources",
    });

    let copyPhase = findBuildPhaseOnTarget(
      xcodeProject,
      "PBXCopyFilesBuildPhase",
      mainTargetUuid,
      EMBED_GROUP_NAME,
    );
    if (!copyPhase) {
      xcodeProject.addBuildPhase(
        [],
        "PBXCopyFilesBuildPhase",
        EMBED_GROUP_NAME,
        mainTargetUuid,
        folderType,
        buildPath,
      );
      copyPhase = findBuildPhaseOnTarget(
        xcodeProject,
        "PBXCopyFilesBuildPhase",
        mainTargetUuid,
        EMBED_GROUP_NAME,
      );
    }

    if (!xcodeProject.pbxBuildFileSection()[productFile.uuid]) {
      xcodeProject.addToPbxBuildFileSection(productFile);
    }
    const buildFiles = xcodeProject.pbxBuildFileSection();
    const alreadyEmbedded = copyPhase.files.some(
      (entry) =>
        entry.value === productFile.uuid ||
        buildFiles[entry.value]?.fileRef === productFile.fileRef,
    );
    if (!alreadyEmbedded) {
      copyPhase.files.push({
        value: productFile.uuid,
        comment: `${productFile.basename} in ${productFile.group}`,
      });
    }

    return cfg;
  });
}

module.exports = function withResearchActionExtension(config) {
  const bundleIdentifier = config.ios?.bundleIdentifier;
  if (!bundleIdentifier) {
    throw new Error("withResearchActionExtension: config.ios.bundleIdentifier is required.");
  }
  const extensionBundleIdentifier = `${bundleIdentifier}.research-action`;
  const appGroupId = `group.${bundleIdentifier}`;
  const keychainAccessGroup = `$(AppIdentifierPrefix)${bundleIdentifier}`;
  const displayName = `Research in ${config.name || "Browne"}`;
  const appleTeamId = config.ios?.appleTeamId;

  const updatedConfig = withExtensionConfig(config, {
    extensionBundleIdentifier,
    appGroupId,
    keychainAccessGroup,
  });

  return withResearchActionXcodeProject(
    withResearchActionFiles(updatedConfig, {
      displayName,
      appGroupId,
      keychainAccessGroup,
    }),
    {
      extensionBundleIdentifier,
      displayName,
      appleTeamId,
    },
  );
};
