import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { compileModsAsync, IOSConfig } from "expo/config-plugins";
import { afterEach, describe, expect, it } from "vite-plus/test";

import withResearchActionExtension from "./withResearchActionExtension.cjs";

const MINIMAL_PBXPROJ = `// !$*UTF8*$!
{
  archiveVersion = 1;
  classes = {
  };
  objectVersion = 54;
  objects = {

/* Begin PBXBuildFile section */
    AA0000010000000000000001 /* AppDelegate.swift in Sources */ = {isa = PBXBuildFile; fileRef = BB0000010000000000000001 /* AppDelegate.swift */; };
/* End PBXBuildFile section */

/* Begin PBXCopyFilesBuildPhase section */
    CC0000010000000000000001 /* Embed Foundation Extensions */ = {
      isa = PBXCopyFilesBuildPhase;
      buildActionMask = 2147483647;
      dstPath = "";
      dstSubfolderSpec = 13;
      files = (
      );
      name = "Embed Foundation Extensions";
      runOnlyForDeploymentPostprocessing = 0;
    };
/* End PBXCopyFilesBuildPhase section */

/* Begin PBXFileReference section */
    AA0000020000000000000001 /* Browne.app */ = {isa = PBXFileReference; explicitFileType = wrapper.application; includeInIndex = 0; path = Browne.app; sourceTree = BUILT_PRODUCTS_DIR; };
    BB0000010000000000000001 /* AppDelegate.swift */ = {isa = PBXFileReference; lastKnownFileType = sourcecode.swift; path = AppDelegate.swift; sourceTree = "<group>"; };
    BB0000020000000000000001 /* Info.plist */ = {isa = PBXFileReference; lastKnownFileType = text.plist.xml; path = Info.plist; sourceTree = "<group>"; };
    BB0000030000000000000001 /* Assets.xcassets */ = {isa = PBXFileReference; lastKnownFileType = folder.assetcatalog; path = Assets.xcassets; sourceTree = "<group>"; };
/* End PBXFileReference section */

/* Begin PBXFrameworksBuildPhase section */
    DD0000010000000000000001 /* Frameworks */ = {
      isa = PBXFrameworksBuildPhase;
      buildActionMask = 2147483647;
      files = (
      );
      runOnlyForDeploymentPostprocessing = 0;
    };
/* End PBXFrameworksBuildPhase section */

/* Begin PBXGroup section */
    EE0000010000000000000001 = {
      isa = PBXGroup;
      children = (
        EE0000020000000000000001 /* Browne */,
        EE0000030000000000000001 /* Products */,
      );
      sourceTree = "<group>";
    };
    EE0000020000000000000001 /* Browne */ = {
      isa = PBXGroup;
      children = (
        BB0000010000000000000001 /* AppDelegate.swift */,
        BB0000020000000000000001 /* Info.plist */,
        BB0000030000000000000001 /* Assets.xcassets */,
      );
      name = Browne;
      path = Browne;
      sourceTree = "<group>";
    };
    EE0000030000000000000001 /* Products */ = {
      isa = PBXGroup;
      children = (
        AA0000020000000000000001 /* Browne.app */,
      );
      name = Products;
      sourceTree = "<group>";
    };
/* End PBXGroup section */

/* Begin PBXNativeTarget section */
    FF0000010000000000000001 /* Browne */ = {
      isa = PBXNativeTarget;
      buildConfigurationList = 110000010000000000000001 /* Build configuration list for PBXNativeTarget "Browne" */;
      buildPhases = (
        220000010000000000000001 /* Sources */,
        DD0000010000000000000001 /* Frameworks */,
        CC0000010000000000000001 /* Embed Foundation Extensions */,
      );
      buildRules = (
      );
      dependencies = (
      );
      name = Browne;
      productName = Browne;
      productReference = AA0000020000000000000001 /* Browne.app */;
      productType = "com.apple.product-type.application";
    };
/* End PBXNativeTarget section */

/* Begin PBXProject section */
    330000010000000000000001 /* Project object */ = {
      isa = PBXProject;
      attributes = {
        LastSwiftUpdateCheck = 1500;
        LastUpgradeCheck = 1500;
        TargetAttributes = {
          FF0000010000000000000001 = {
            CreatedOnToolsVersion = 15.0;
          };
        };
      };
      buildConfigurationList = 440000010000000000000001 /* Build configuration list for PBXProject "Browne" */;
      compatibilityVersion = "Xcode 14.0";
      developmentRegion = en;
      hasScannedForEncodings = 0;
      knownRegions = (
        en,
        Base,
      );
      mainGroup = EE0000010000000000000001;
      productRefGroup = EE0000030000000000000001 /* Products */;
      projectDirPath = "";
      projectRoot = "";
      targets = (
        FF0000010000000000000001 /* Browne */,
      );
    };
/* End PBXProject section */

/* Begin PBXSourcesBuildPhase section */
    220000010000000000000001 /* Sources */ = {
      isa = PBXSourcesBuildPhase;
      buildActionMask = 2147483647;
      files = (
        AA0000010000000000000001 /* AppDelegate.swift in Sources */,
      );
      runOnlyForDeploymentPostprocessing = 0;
    };
/* End PBXSourcesBuildPhase section */

/* Begin XCBuildConfiguration section */
    550000010000000000000001 /* Debug */ = {
      isa = XCBuildConfiguration;
      buildSettings = {
        PRODUCT_NAME = Browne;
      };
      name = Debug;
    };
    550000020000000000000001 /* Release */ = {
      isa = XCBuildConfiguration;
      buildSettings = {
        PRODUCT_NAME = Browne;
      };
      name = Release;
    };
    660000010000000000000001 /* Debug */ = {
      isa = XCBuildConfiguration;
      buildSettings = {
        PRODUCT_NAME = Browne;
      };
      name = Debug;
    };
    660000020000000000000001 /* Release */ = {
      isa = XCBuildConfiguration;
      buildSettings = {
        PRODUCT_NAME = Browne;
      };
      name = Release;
    };
/* End XCBuildConfiguration section */

/* Begin XCConfigurationList section */
    110000010000000000000001 /* Build configuration list for PBXNativeTarget "Browne" */ = {
      isa = XCConfigurationList;
      buildConfigurations = (
        550000010000000000000001 /* Debug */,
        550000020000000000000001 /* Release */,
      );
      defaultConfigurationIsVisible = 0;
      defaultConfigurationName = Release;
    };
    440000010000000000000001 /* Build configuration list for PBXProject "Browne" */ = {
      isa = XCConfigurationList;
      buildConfigurations = (
        660000010000000000000001 /* Debug */,
        660000020000000000000001 /* Release */,
      );
      defaultConfigurationIsVisible = 0;
      defaultConfigurationName = Release;
    };
/* End XCConfigurationList section */
  };
  rootObject = 330000010000000000000001 /* Project object */;
}
`;

const tempRoots: string[] = [];

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
});

function createIosFixture(options?: { readonly withoutEmbedPhase?: boolean }) {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "browne-research-action-"));
  tempRoots.push(root);
  const pbxprojPath = NodePath.join(root, "ios/Browne.xcodeproj/project.pbxproj");
  NodeFS.mkdirSync(NodePath.dirname(pbxprojPath), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(root, "ios/Browne"), { recursive: true });
  const content = options?.withoutEmbedPhase
    ? MINIMAL_PBXPROJ.replace(
        "        CC0000010000000000000001 /* Embed Foundation Extensions */,\n",
        "",
      ).replace(
        `/* Begin PBXCopyFilesBuildPhase section */
    CC0000010000000000000001 /* Embed Foundation Extensions */ = {
      isa = PBXCopyFilesBuildPhase;
      buildActionMask = 2147483647;
      dstPath = "";
      dstSubfolderSpec = 13;
      files = (
      );
      name = "Embed Foundation Extensions";
      runOnlyForDeploymentPostprocessing = 0;
    };
/* End PBXCopyFilesBuildPhase section */`,
        "",
      )
    : MINIMAL_PBXPROJ;
  NodeFS.writeFileSync(pbxprojPath, content, "utf8");
  return { root, pbxprojPath };
}

describe("withResearchActionExtension", () => {
  it("writes Info.plist, entitlements, Swift sources, icon assets, and wires Xcode target reusing Embed Foundation Extensions", async () => {
    const { root, pbxprojPath } = createIosFixture();
    const baseConfig = {
      name: "Browne",
      slug: "browne",
      version: "2.3.0",
      ios: {
        bundleIdentifier: "com.nicolasmertens.browne",
        appleTeamId: "33QSRBWAD4",
        buildNumber: "42",
      },
    };

    const config = withResearchActionExtension(baseConfig);
    expect(config.ios?.entitlements?.["com.apple.security.application-groups"]).toContain(
      "group.com.nicolasmertens.browne",
    );
    expect(config.ios?.entitlements?.["keychain-access-groups"]).toContain(
      "$(AppIdentifierPrefix)com.nicolasmertens.browne",
    );
    const easExtensions = config.extra?.eas?.build?.experimental?.ios?.appExtensions;
    expect(easExtensions).toEqual([
      {
        targetName: "BrowneResearchAction",
        bundleIdentifier: "com.nicolasmertens.browne.research-action",
        entitlements: {
          "com.apple.security.application-groups": ["group.com.nicolasmertens.browne"],
          "keychain-access-groups": ["$(AppIdentifierPrefix)com.nicolasmertens.browne"],
        },
      },
    ]);

    await compileModsAsync(config, {
      projectRoot: root,
      platforms: ["ios"],
    });

    const targetDir = NodePath.join(root, "ios/BrowneResearchAction");
    const plist = NodeFS.readFileSync(NodePath.join(targetDir, "Info.plist"), "utf8");
    expect(plist).toContain("<string>Research in Browne</string>");
    expect(plist).toContain("<string>com.apple.ui-services</string>");
    expect(plist).toContain("<key>NSExtensionActionWantsFullScreenPresentation</key>");
    expect(plist).toContain("<false/>");
    expect(plist).toContain("<key>NSAllowsArbitraryLoads</key>");
    expect(plist).toContain("<key>BrowneKeychainAccessGroup</key>");
    expect(plist).toContain("<string>$(AppIdentifierPrefix)com.nicolasmertens.browne</string>");

    const entitlements = NodeFS.readFileSync(
      NodePath.join(targetDir, "BrowneResearchAction.entitlements"),
      "utf8",
    );
    expect(entitlements).toContain("<string>group.com.nicolasmertens.browne</string>");
    expect(entitlements).toContain(
      "<string>$(AppIdentifierPrefix)com.nicolasmertens.browne</string>",
    );

    expect(NodeFS.existsSync(NodePath.join(targetDir, "ResearchActionViewController.swift"))).toBe(
      true,
    );
    expect(NodeFS.existsSync(NodePath.join(targetDir, "ResearchKeychainStore.swift"))).toBe(true);
    expect(
      NodeFS.existsSync(NodePath.join(targetDir, "Assets.xcassets/AppIcon.appiconset/AppIcon.png")),
    ).toBe(true);

    const pbxproj = IOSConfig.XcodeUtils.getPbxproj(root);
    const parsedOnce = NodeFS.readFileSync(pbxprojPath, "utf8");
    expect(pbxproj.pbxNativeTargetSection()).toBeDefined();
    expect(parsedOnce).toContain("BrowneResearchAction.appex");
    expect(parsedOnce).toContain('"com.nicolasmertens.browne.research-action"');
    expect(parsedOnce).toContain('INFOPLIST_KEY_CFBundleDisplayName = "Research in Browne"');
    // Reuses the existing Embed Foundation Extensions phase instead of creating a duplicate.
    expect(parsedOnce.match(/isa = PBXCopyFilesBuildPhase;/g)?.length).toBe(1);
    // Dedicated Info.plist and Assets.xcassets file references for BrowneResearchAction.
    expect(parsedOnce.match(/path = Info\.plist;/g)?.length).toBe(2);
    expect(parsedOnce.match(/path = Assets\.xcassets;/g)?.length).toBe(2);

    // Running a second time against the modified project is idempotent.
    const configAgain = withResearchActionExtension({
      name: "Browne",
      slug: "browne",
      version: "2.3.0",
      ios: {
        bundleIdentifier: "com.nicolasmertens.browne",
        appleTeamId: "33QSRBWAD4",
        buildNumber: "42",
      },
    });
    await compileModsAsync(configAgain, {
      projectRoot: root,
      platforms: ["ios"],
    });
    const parsedTwice = NodeFS.readFileSync(pbxprojPath, "utf8");
    expect(
      parsedTwice.match(/BrowneResearchAction\.appex in Embed Foundation Extensions/g)?.length,
    ).toBe(2);
    expect(parsedTwice.match(/isa = PBXCopyFilesBuildPhase;/g)?.length).toBe(1);
  });

  it("creates Embed Foundation Extensions when absent", async () => {
    const { root, pbxprojPath } = createIosFixture({ withoutEmbedPhase: true });
    const config = withResearchActionExtension({
      name: "Browne",
      slug: "browne",
      version: "2.3.0",
      ios: {
        bundleIdentifier: "com.nicolasmertens.browne",
        appleTeamId: "33QSRBWAD4",
      },
    });
    await compileModsAsync(config, {
      projectRoot: root,
      platforms: ["ios"],
    });
    const pbxproj = NodeFS.readFileSync(pbxprojPath, "utf8");
    expect(pbxproj.match(/isa = PBXCopyFilesBuildPhase;/g)?.length).toBe(1);
    expect(pbxproj).toContain("BrowneResearchAction.appex in Embed Foundation Extensions");
  });
});
