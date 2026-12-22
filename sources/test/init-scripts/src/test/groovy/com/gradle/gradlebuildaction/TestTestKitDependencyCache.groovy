package com.gradle.gradlebuildaction

import static org.junit.Assume.assumeTrue

class TestTestKitDependencyCache extends BaseInitScriptTest {
    def initScript = 'gradle-actions.testkit-dependency-cache.init.gradle'

    def "sets read-only dependency cache on test tasks with #testGradleVersion"() {
        assumeTrue testGradleVersion.compatibleWithCurrentJvm

        when:
        def result = runWithEnv(testGradleVersion, [GRADLE_ACTIONS_TESTKIT_DEPENDENCY_CACHE: '/shared-cache'])

        then:
        result.output.contains('test: /shared-cache')
        result.output.contains('exec: null')

        where:
        testGradleVersion << ALL_VERSIONS
    }

    def "is compatible with isolated projects"() {
        assumeTrue GRADLE_8_X.compatibleWithCurrentJvm

        given:
        settingsFile << "include 'sub'"
        new File(testProjectDir, 'sub').mkdirs()

        expect:
        run(['help', '-Dorg.gradle.unsafe.isolated-projects=true'], initScript, GRADLE_8_X.gradleVersion, [],
            [GRADLE_ACTIONS_TESTKIT_DEPENDENCY_CACHE: '/shared-cache'])
    }

    def "does not set read-only dependency cache when not enabled"() {
        assumeTrue GRADLE_8_X.compatibleWithCurrentJvm

        expect:
        runWithEnv(GRADLE_8_X, [:]).output.contains('test: null')
    }

    def "does not override an existing read-only dependency cache"() {
        assumeTrue GRADLE_8_X.compatibleWithCurrentJvm

        expect:
        runWithEnv(GRADLE_8_X, [
            GRADLE_ACTIONS_TESTKIT_DEPENDENCY_CACHE: '/shared-cache',
            GRADLE_RO_DEP_CACHE: testProjectDir.absolutePath
        ]).output.contains("test: ${testProjectDir.absolutePath}")
    }

    private runWithEnv(TestGradleVersion testGradleVersion, Map<String, String> env) {
        buildFile << """
            apply plugin: 'java'
            task execTask(type: Exec)
            task printEnv {
                def testValue = tasks.getByName('test').environment['GRADLE_RO_DEP_CACHE']
                def execValue = tasks.getByName('execTask').environment['GRADLE_RO_DEP_CACHE']
                doLast {
                    println "test: \$testValue"
                    println "exec: \$execValue"
                }
            }
        """
        return run(['printEnv'], initScript, testGradleVersion.gradleVersion, [], env)
    }
}
